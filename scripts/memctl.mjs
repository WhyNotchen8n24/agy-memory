import fs from 'node:fs';
import path from 'node:path';
import { memHome, init, workspace, decodePath } from '../lib/paths.mjs';
import { read, readJSON, atomicWrite, unlink, mkdir, acquireLock, releaseLock } from '../lib/io.mjs';
import { initializeMemory, memoryFiles, version, history, rollback, importLines, commit, listRollouts, writeRollout } from '../lib/store.mjs';
import { sections, workspaceBlocks, renderSummary } from '../lib/summary.mjs';
import { safeText, forgotten } from '../lib/redact.mjs';
import { runWorker } from '../worker/worker.mjs';
import { readTranscript } from '../lib/transcript.mjs';
import { readiness, backendState, resetProviderBackoff } from '../lib/backend.mjs';
import { writeApiKey, deleteApiKey, promptAndSaveApiKey } from '../lib/vault.mjs';

const [command = 'status', ...args] = process.argv.slice(2);
const home = memHome();
let token;
const lock = path.join(home, 'state', 'worker.lock');
try {
  const cfg = init(home);
  initializeMemory(home, cfg);
  if (['forget', 'rollback', 'import', 'wipe'].includes(command)) {
    token = acquireLock(lock);
    if (!token) throw new Error('worker 正在整理，请稍后重试');
  }
  const file = name => path.join(home, 'memory', name);
  if (['recall', 'chat'].includes(command)) {
    const recall = await import('../lib/recall.mjs');
    console.log(recall[command](home, cfg, args));
  } else if (command === 'set-key' || command === 'clear-key') {
    if (args.length && !(command === 'set-key' && args.length === 1 && args[0] === '--stdin')) throw new Error('密钥管理参数无效');
    let result, dialogToken;
    const dialogLock = path.join(home, 'state', 'key-dialog.lock');
    if (command === 'clear-key') result = deleteApiKey();
    else if (!args.length) {
      dialogToken = acquireLock(dialogLock);
      if (!dialogToken) { console.log('密码输入框已在打开状态。'); process.exit(0); }
      try { result = promptAndSaveApiKey(); } finally { releaseLock(dialogLock, dialogToken); }
    } else {
      const chunks = [];
      let size = 0;
      for await (const chunk of process.stdin) {
        size += chunk.length;
        if (size > 4096) throw new Error('输入超出上限');
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      try { result = writeApiKey(raw); } finally { raw.fill(0); for (const chunk of chunks) chunk.fill(0); }
    }
    const messages = { saved: '备用 API Key 已提交生效，将按 codex -> agy -> deepseek -> local 自动顺延。',
      cleared: '已清除系统凭据库中的备用 API Key。', empty: '未输入内容，保留原状。', cancelled: '已取消输入。', timeout: '已取消输入。' };
    if (!Object.hasOwn(messages, result.action)) throw new Error('无法更新 Windows 系统凭据，请检查凭据库权限后重试');
    if (result.ok) resetProviderBackoff(home);
    console.log(messages[result.action]);
  } else if (command === 'status') {
    const state = backendState(home), ready = readiness(cfg);
    const pending = new Set();
    for (const line of read(path.join(home, 'state', 'queue.jsonl')).split('\n')) {
      try { pending.add(JSON.parse(line).conversationId); } catch {}
    }
    for (const [id, conv] of Object.entries(readJSON(path.join(home, 'state', 'convs.json')))) {
      if (conv.incognito || conv.retryCount >= cfg.maxRetryCount) continue;
      const tfPath = decodePath(conv.transcriptPath);
      try { if (conv.processedSize !== undefined && fs.statSync(tfPath).size === conv.processedSize) continue; } catch { continue; }
      if (readTranscript(tfPath, conv.processedStepIdx, cfg.incognitoMarker).users.length) pending.add(id);
    }
    console.log(JSON.stringify({ home, VERSION: version(home), lastConsolidateTs: state.lastConsolidateTs || null,
      backend: ['auto','codex','agy','deepseek'].includes(cfg.backend) ? state.lastBackend || cfg.backend : cfg.backend,
      backoffUntil: state.providers.codex.nextRetryAt, todayCalls: state.count, lastBackend: state.lastBackend,
      cascadeOrder: ready.activeCascade, providers: {
        codex: { available: ready.codexAvailable, ...state.providers.codex },
        agy: { available: ready.agyAvailable, ...state.providers.agy },
        deepseek: { configured: ready.deepseekConfigured, ...state.providers.deepseek }
      },
      pendingConversations: pending.size,
      paused: fs.existsSync(path.join(home, 'state', 'paused')) }, null, 2));
  } else if (command === 'show') {
    const kind = args[0] || 'summary';
    const summary = read(file('memory_summary.md')), parts = sections(summary);
    if (kind === 'workspace') {
      if (!args[1]) throw new Error('请提供工作区路径');
      const slug = workspace(args[1]).slug;
      console.log(['近期任务与项目路由', '较早历史索引'].flatMap(h => {
        const lines = workspaceBlocks(parts[h]).get(slug);
        return lines?.some(l => l.startsWith('- ')) ? [`## ${h}`, `### ${slug}`, ...lines] : [];
      }).join('\n'));
    } else if (['summary', 'global'].includes(kind)) console.log(summary);
    else if (kind === 'pinned') console.log(read(file('pinned.md')));
    else if (kind === 'recent') console.log(['## 近期任务与项目路由', ...(parts['近期任务与项目路由'] || [])].join('\n'));
    else throw new Error('未知记忆类型');
  } else if (command === 'search') {
    const query = args.join(' ').toLowerCase();
    if (!query) throw new Error('请提供搜索词');
    const files = [...memoryFiles(home).map(file), ...listRollouts(home).map(r => r.file)];
    let hits = 0;
    for (const source of files) read(source).split('\n').forEach((line, i) => {
      if (line.toLowerCase().includes(query)) { hits++; console.log(`${path.relative(home, source)}:${i + 1}: ${line}`); }
    });
    if (!hits) console.log('未在提炼记忆中命中；如需搜索过往原始对话、代码或命令，请改用 recall 命令。');
  } else if (command === 'forget') {
    const query = safeText(args.join(' '));
    if (query.length < 2) throw new Error('遗忘词至少两个字符，且不能包含敏感信息');
    const old = read(file('forget.txt')).split('\n').filter(Boolean);
    if (!old.some(word => word.toLowerCase() === query.toLowerCase())) old.push(query);
    atomicWrite(file('forget.txt'), `${old.join('\n')}\n`);
    for (const name of memoryFiles(home)) atomicWrite(file(name), read(file(name)).split('\n').filter(line => !line.startsWith('- ') || !forgotten(line, [query])).join('\n'));
    for (const roll of listRollouts(home)) {
      roll.items = roll.items.filter(item => !forgotten(item.text, [query]));
      if (forgotten(roll.summary, [query])) roll.summary = '';
      if (forgotten(roll.topic || '', [query])) roll.topic = 'session';
      writeRollout(roll);
    }
    atomicWrite(file('memory_summary.md'), renderSummary(sections(read(file('memory_summary.md')))));
    commit(home, 'forget');
    console.log('已遗忘，后续合并将继续过滤此关键词。');
  } else if (command === 'sync') {
    if (!await runWorker({ home, force: true })) throw new Error('worker 正在运行或同步失败，请稍后重试');
    console.log('同步完成');
  } else if (command === 'pause') {
    atomicWrite(path.join(home, 'state', 'paused'), ''); console.log('已暂停学习');
  } else if (command === 'resume') {
    unlink(path.join(home, 'state', 'paused')); console.log('已恢复学习');
  } else if (command === 'history') console.log(history(home));
  else if (command === 'rollback') { rollback(home, args[0]); console.log('已恢复为新版本'); }
  else if (command === 'import') {
    if (!args[0]) throw new Error('请提供 Markdown 文件路径');
    importLines(home, fs.readFileSync(path.resolve(args[0]), 'utf8'), cfg); console.log('导入完成');
  } else if (command === 'export') {
    if (!args[0]) throw new Error('请提供目标目录');
    const dest = path.resolve(args[0]);
    for (const name of memoryFiles(home)) { mkdir(path.dirname(path.join(dest, name))); atomicWrite(path.join(dest, name), read(file(name))); }
    atomicWrite(path.join(dest, 'forget.txt'), read(file('forget.txt')));
    for (const roll of listRollouts(home)) atomicWrite(path.join(dest, 'rollouts', path.basename(roll.file)), read(roll.file));
    console.log(dest);
  } else if (command === 'wipe') {
    if (args[0] !== '--yes') throw new Error('清空需传入 wipe --yes');
    const dest = path.join(home, 'trash', `${Date.now()}`);
    mkdir(dest);
    // Pause first so hooks will not start another worker during the move.
    atomicWrite(path.join(home, 'state', 'paused'), '');
    for (const name of ['memory', 'rollouts', 'state']) fs.renameSync(path.join(home, name), path.join(dest, name));
    releaseLock(path.join(dest, 'state', 'worker.lock'), token); token = null;
    console.log(`数据已移至 ${dest}，请手动删除该目录。`);
  } else throw new Error('未知命令');
} catch (error) {
  const known = { invalid_revision: '版本号或提交哈希格式无效', revision_missing: '未找到对应的历史版本', backup_missing: '未找到可用的本地备份' };
  const msg = known[error?.message] || error?.message || '';
  console.error(/[\u4e00-\u9fff]/u.test(msg) ? msg : '操作失败，请检查参数和文件权限');
  process.exitCode = 1;
} finally { if (token) releaseLock(lock, token); }
