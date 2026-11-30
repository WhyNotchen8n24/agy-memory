import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { readJSON, atomicWrite, acquireLock, releaseLock } from './io.mjs';
import { encodePath, decodePath, conversationId, workspace, excluded } from './paths.mjs';
import { forgetWords, listRollouts } from './store.mjs';
import { cleanUser, unpackArgs, isIncognito } from './transcript.mjs';
import { stripPrivate, redact, isSensitive, forgotten, safeText } from './redact.mjs';

const catalogFile = home => path.join(home, 'state', 'catalog.json');
const number = (value, fallback) => Number.isFinite(value) ? Math.round(value) : fallback;
function record(value) {
  if (!value || typeof value.transcriptPath !== 'string' || !value.transcriptPath.startsWith('b64:') || !decodePath(value.transcriptPath)) return null;
  const slug = typeof value.slug === 'string' && /^[a-z0-9-]*$/.test(value.slug) && safeText(value.slug) === value.slug ? value.slug : '';
  return { transcriptPath: encodePath(decodePath(value.transcriptPath)), slug, ts: number(value.ts, 0), size: number(value.size, -1), incognito: !!value.incognito };
}
const sameRecord = (a, b) => Boolean(a && b) && a.transcriptPath === b.transcriptPath && a.slug === b.slug
  && a.ts === b.ts && a.size === b.size && a.incognito === b.incognito;
function preferFull(file) {
  const full = path.join(path.dirname(file), 'transcript_full.jsonl');
  return path.basename(file) === 'transcript.jsonl' && fs.existsSync(full) ? full : file;
}
// agy may return the session ID before its first transcript is flushed.
function awaitingPrivateTranscript(row) {
  if (!row?.incognito) return false;
  const file = decodePath(row.transcriptPath), dir = path.dirname(file);
  return /^(?:transcript|transcript_full)\.jsonl$/.test(path.basename(file)) && path.basename(dir) === 'logs'
    && path.basename(path.dirname(dir)) === '.system_generated' && fs.existsSync(path.resolve(dir, '..', '..'));
}
// This short metadata lock is independent of worker.lock and is never held while scanning.
export function updateCatalog(home, updates) {
  const lock = path.join(home, 'state', 'catalog.lock');
  let token;
  for (const ms of [0, 10, 20, 40, 80]) {
    if (ms) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    token = acquireLock(lock);
    if (token) break;
  }
  if (!token) throw new Error('会话目录正在更新，请稍后重试');
  try {
    const current = readJSON(catalogFile(home)), merged = {};
    for (const [id, value] of Object.entries(current)) {
      const clean = record(value);
      if (clean) merged[conversationId(id)] = clean;
    }
    for (const [rawId, value] of Object.entries(updates)) {
      const id = conversationId(rawId);
      if (value === null) { delete merged[id]; continue; }
      const next = record(value), old = merged[id];
      if (!next) continue;
      merged[id] = { ...(old && old.ts > next.ts ? old : next), slug: next.slug || old?.slug || '',
        incognito: !!old?.incognito || next.incognito };
    }
    for (const [id, value] of Object.entries(merged)) {
      try {
        const file = preferFull(decodePath(value.transcriptPath));
        fs.statSync(file);
        value.transcriptPath = encodePath(file);
      } catch (e) { if ((e.code === 'ENOENT' || e.code === 'ENOTDIR') && !awaitingPrivateTranscript(value)) delete merged[id]; }
    }
    const kept = {};
    let bytes = 3, count = 0; // Braces and trailing newline.
    for (const [id, value] of Object.entries(merged).sort((a, b) => b[1].ts - a[1].ts).slice(0, 5000)) {
      const cost = Buffer.byteLength(`${JSON.stringify(id)}:${JSON.stringify(value)}`) + (count ? 1 : 0);
      if (bytes + cost >= 600_000) break;
      kept[id] = value; bytes += cost; count++;
    }
    atomicWrite(catalogFile(home), `${JSON.stringify(kept)}\n`);
    return kept;
  } finally { releaseLock(lock, token); }
}

function brainDirs(env) {
  if (typeof env.AGY_MEMORY_BRAIN_DIRS === 'string') return env.AGY_MEMORY_BRAIN_DIRS.split(path.delimiter).filter(Boolean);
  const root = path.join(os.homedir(), '.gemini');
  try { return fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory() && e.name.startsWith('antigravity')).map(e => path.join(root, e.name, 'brain')); }
  catch { return []; }
}
function sniffWorkspace(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(16 * 1024), count = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const text = new StringDecoder('utf8').write(buffer.subarray(0, count)).replace(/\\r\\n|\\n/g, '\n').replaceAll('\\\\', '\\');
    return text.match(/(?:Command Working Directory|Active Workspaces|Workspace):\s*(?:\[\s*)?(?:-\s*)?[`"']?((?:[A-Za-z]:[\\/]|\/)[^\r\n`"'<>\]]*)/i)?.[1].trim() || '';
  } catch { return ''; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}
export function collectSessions(home, cfg, env = process.env) {
  const rawCached = readJSON(catalogFile(home)), baseline = new Map(), sessions = new Map(), removals = {};
  for (const [rawId, row] of Object.entries(rawCached)) {
    const clean = record(row);
    if (clean) baseline.set(conversationId(rawId), clean);
    else removals[rawId] = null;
  }
  const add = (rawId, value) => {
    const next = record(value);
    if (!next) return;
    const id = conversationId(rawId), old = sessions.get(id);
    let newer = !old || next.ts >= old.ts;
    if (old && old.transcriptPath !== next.transcriptPath) {
      const valid = fs.existsSync(preferFull(decodePath(next.transcriptPath)));
      if (valid !== fs.existsSync(preferFull(decodePath(old.transcriptPath)))) newer = valid;
    }
    sessions.set(id, { ...(newer ? next : old), id, size: next.size < 0 && old?.transcriptPath === next.transcriptPath ? old.size : (newer ? next.size : old.size), slug: (newer ? next.slug : old.slug) || old?.slug || next.slug,
      incognito: !!old?.incognito || next.incognito });
  };
  for (const [id, row] of baseline) add(id, row);
  for (const [id, row] of Object.entries(readJSON(path.join(home, 'state', 'convs.json')))) add(id, {
    transcriptPath: row.transcriptPath, slug: row.slug, ts: row.lastStopTs, size: row.processedSize, incognito: row.incognito
  });
  const rollSlugs = new Map(listRollouts(home).filter(r => r.conversationId && r.slug).map(r => [conversationId(r.conversationId), r.slug]));
  for (const brain of brainDirs(env)) {
    let dirs;
    try { dirs = fs.readdirSync(brain, { withFileTypes: true }); } catch { continue; }
    for (const dir of dirs.filter(e => e.isDirectory())) {
      const file = preferFull(path.join(brain, dir.name, '.system_generated', 'logs', 'transcript.jsonl'));
      try { const stat = fs.statSync(file); add(dir.name, { transcriptPath: encodePath(file), ts: stat.mtimeMs, size: -1 }); } catch {}
    }
  }
  const wsFile = path.join(home, 'state', 'workspaces.json'), workspaces = readJSON(wsFile);
  let wsDirty = false;
  const changes = {};
  for (const [id, session] of sessions) {
    const file = preferFull(decodePath(session.transcriptPath));
    let stat;
    try { stat = fs.statSync(file); } catch (e) {
      if ((e.code === 'ENOENT' || e.code === 'ENOTDIR') && baseline.has(id) && !awaitingPrivateTranscript(session)) removals[id] = null;
      sessions.delete(id); continue;
    }
    session.transcriptPath = encodePath(file);
    session.ts = Math.max(session.ts, Math.round(stat.mtimeMs));
    session.slug ||= rollSlugs.get(id) || '';
    let wsPath = decodePath(workspaces[session.slug]?.path);
    if (!session.slug && !session.incognito && session.size !== stat.size) {
      wsPath = sniffWorkspace(file);
      if (wsPath && !excluded(wsPath, cfg)) {
        const ws = workspace(wsPath);
        if (ws.slug) {
          session.slug = ws.slug;
          const encoded = encodePath(ws.path);
          if (workspaces[ws.slug]?.name !== ws.name || workspaces[ws.slug]?.path !== encoded) {
            workspaces[ws.slug] = { name: ws.name, path: encoded }; wsDirty = true;
          }
        }
      }
    }
    if (excluded(wsPath, cfg)) { if (baseline.has(id)) removals[id] = null; sessions.delete(id); continue; }
    session.size = stat.size;
    if (!sameRecord(baseline.get(id), session)) changes[id] = session;
  }
  if (wsDirty) atomicWrite(wsFile, `${JSON.stringify(workspaces, null, 2)}\n`);
  if (Object.keys(changes).length || Object.keys(removals).length) {
    try { updateCatalog(home, { ...changes, ...removals }); } catch {}
  }
  return [...sessions.values()].sort((a, b) => b.ts - a.ts);
}

export function streamLines(file, onLine) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return false; }
  const buffer = Buffer.alloc(65536), decoder = new StringDecoder('utf8');
  let carry = '', dropping = false, index = 0, first = true;
  const piece = (text, end) => {
    if (!dropping) {
      carry += text;
      if (carry.length > 2_000_000 && !/USER_INPUT|PLANNER_RESPONSE/.test(carry.slice(0, 512))) { carry = ''; dropping = true; }
    }
    if (!end) return true;
    let keepGoing = true;
    if (!dropping) keepGoing = onLine((first ? carry.replace(/^\uFEFF/, '') : carry).replace(/\r$/, ''), index) !== false;
    index++; first = false; carry = ''; dropping = false;
    return keepGoing;
  };
  try {
    for (;;) {
      const count = fs.readSync(fd, buffer, 0, buffer.length, null);
      const text = count ? decoder.write(buffer.subarray(0, count)) : decoder.end();
      let start = 0;
      for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', start)) {
        if (!piece(text.slice(start, at), true)) return;
        start = at + 1;
      }
      if (!piece(text.slice(start), false)) return;
      if (!count) break;
    }
      if (carry || dropping) piece('', true);
      return true;
    } finally { try { fs.closeSync(fd); } catch {} }
  }
const SELF_QUERY_CMD = /\bmemctl\.mjs\b[^|;&\r\n]*\b(?:recall|chat|search|show|status|history|set-key|clear-key)\b/i;
const visible = value => typeof value === 'string' ? value : Array.isArray(value)
  ? value.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join('\n') : '';
function* blocks(row) {
  const raw = visible(row.content ?? row.text ?? row.userInput);
  if (row.type === 'USER_INPUT') { yield { label: '用户提问', text: cleanUser(raw), isCode: false, injected: /^\s*\[agy-memory\]/.test(cleanUser(raw)) }; return; }
  const text = stripPrivate(raw).replace(/<(thinking|think|analysis)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '');
  if (text) yield { label: 'AI 回复', text, isCode: text.includes('```'), injected: /^\s*\[agy-memory\]/.test(text) };
  const code = (label, text) => ({ label, text: typeof text === 'string' ? text : '', isCode: true });
  for (const call of Array.isArray(row.tool_calls) ? row.tool_calls : []) {
    const name = call.name ?? call.function?.name ?? '', args = unpackArgs(call.args ?? call.function?.arguments);
    if (typeof name !== 'string') continue;
    const target = args.Path ?? args.path ?? '';
    if (name === 'write_file') yield code(`写入文件 ${target}`, args.Content ?? args.content);
    else if (name === 'edit_file') yield code(`修改文件 ${target}`, [args.Target ?? args.target, args.Replacement ?? args.replacement].filter(v => typeof v === 'string').join('\n'));
    else if (name.endsWith('apply_edits')) {
      for (const edit of Array.isArray(args.edits) ? args.edits : []) {
        if (typeof edit.create === 'string') yield code(`创建文件 ${edit.path ?? edit.Path ?? ''}`, edit.create);
        for (const hunk of Array.isArray(edit.hunks) ? edit.hunks : []) yield code(`修改文件 ${edit.path ?? edit.Path ?? ''}`, hunk.replacement ?? hunk.Replacement);
      }
    } else if (name === 'exit_plan_mode') {
      const plan = args.plan ?? args.Plan;
      if (typeof plan === 'string') yield { label: '提交方案计划', text: plan, isCode: false };
    } else if (name === 'run_command' || name.endsWith('run_checks')) {
      const cmds = [args.CommandLine ?? args.command ?? args.cmd, ...(Array.isArray(args.commands) ? args.commands.map(c => c?.command ?? c?.CommandLine) : [])];
      for (const cmd of cmds) if (typeof cmd === 'string' && !SELF_QUERY_CMD.test(cmd)) yield code('执行命令', cmd);
    }
  }
}
function cleanBlock(block, words) {
  if (block.injected) return null;
  const label = stripPrivate(block.label);
  if (isSensitive(label) || forgotten(label, words)) return null;
  const kept = stripPrivate(block.text).split(/\r?\n/).filter(line => !isSensitive(line) && !forgotten(line, words)).join('\n');
  if (!kept.trim()) return null;
  let clean = redact(kept);
  if (block.isCode && clean.length > 60_000) clean = `${clean.slice(0, 60_000)}\n...（单文件过长已截断）`;
  return { ...block, label: redact(label), text: clean };
}
function coarseProbes(tokens) {
  if (!tokens.length) return null;
  const probes = tokens.map(t => t.split(/[\\"]+/).sort((a, b) => b.length - a.length)[0]).filter(Boolean);
  return probes.length ? probes : null;
}
function scanSession(home, cfg, session, { tokens = [], range = [0, Infinity] } = {}, onBlock) {
  if (session.incognito) return false;
  const words = forgetWords(home), probes = coarseProbes(tokens);
  let incognito = false;
  streamLines(decodePath(session.transcriptPath), (line, step) => {
    const user = line.includes('"USER_INPUT"');
    if (!user && !line.includes('"PLANNER_RESPONSE"')) return;
    const privacyCheck = user && (isIncognito(line, cfg.incognitoMarker) || line.includes('\\u') || (cfg.incognitoMarker && line.includes(JSON.stringify(cfg.incognitoMarker).slice(1, -1))));
    if (!privacyCheck && (step < range[0] || step > range[1] || (probes && !probes.some(p => line.toLowerCase().includes(p))))) return;
    let row;
    try { row = JSON.parse(line); } catch { return; }
    if (!row || !['USER_INPUT', 'PLANNER_RESPONSE'].includes(row.type)) return;
    if (row.type === 'USER_INPUT' && isIncognito(visible(row.content ?? row.text ?? row.userInput), cfg.incognitoMarker)) {
      incognito = true; return false;
    }
    if (step < range[0] || step > range[1]) return;
    for (const block of blocks(row)) {
      const clean = cleanBlock(block, words);
      if (clean) onBlock({ ...clean, step });
    }
  });
  if (incognito) { session.incognito = true; try { updateCatalog(home, { [session.id]: session }); } catch {} }
  return !incognito;
}

function parseArgs(args, values, flags = []) {
  const options = {}, rest = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (flags.includes(arg)) options[arg.slice(2)] = true;
    else if (values.includes(arg)) {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`参数 ${arg} 需要提供值`);
      options[arg.slice(2)] = args[++i];
    } else if (arg.startsWith('--')) throw new Error(`未知参数 ${arg}`);
    else rest.push(arg);
  }
  return { options, rest };
}
function snippet(text, tokens) {
  const lines = text.split('\n'), index = lines.findIndex(l => tokens.some(t => l.toLowerCase().includes(t)));
  const excerpt = lines.slice(Math.max(0, index - 2), index + 6).join('\n');
  if (excerpt.length <= 420) return excerpt;
  const at = Math.min(...tokens.map(t => excerpt.toLowerCase().indexOf(t)).filter(n => n >= 0));
  const start = Math.max(0, (Number.isFinite(at) ? at : 0) - 100);
  return excerpt.slice(start, start + 420);
}
export function recall(home, cfg, args, env = process.env) {
  const { options, rest } = parseArgs(args, ['--workspace', '--limit', '--exclude'], ['--code', '--all']);
  const query = rest.join(' ').trim().toLowerCase();
  if (!query) throw new Error('请提供要回溯的关键词');
  if (forgotten(query, forgetWords(home))) return '该关键词已被标记为遗忘，不返回历史记录。';
  if (options.limit && !/^(?:[1-9]|10)$/.test(options.limit)) throw new Error('条数应为 1 到 10');
  const limit = Number(options.limit || 6), tokens = [...new Set(query.split(/\s+/))];
  const slug = options.workspace ? workspace(options.workspace).slug : '';
  const exclude = options.exclude || env.ANTIGRAVITY_CONVERSATION_ID;
  const sessions = collectSessions(home, cfg, env);
  const order = (a, b) => b.score - a.score || b.session.ts - a.session.ts;
  const runSearch = (searchTokens, minMatched = 1) => {
    const full = [], partial = [];
    let scanned = 0, complete = 0;
    for (const session of sessions) {
      if (session.incognito || (exclude && session.id === conversationId(exclude))) continue;
      const matched = new Set(), hits = [];
      let phrase = false, code = false;
      const allowed = scanSession(home, cfg, session, { tokens: searchTokens }, block => {
        if (options.code && !block.isCode) return;
        const text = `${block.label}\n${block.text}`.toLowerCase(), found = searchTokens.filter(t => text.includes(t));
        if (!found.length) return;
        found.forEach(t => matched.add(t)); phrase ||= text.includes(query); code ||= block.isCode;
        hits.push({ ...block, text: snippet(block.text, searchTokens), score: found.length * 100 + (text.includes(query) ? 40 : 0) + (block.isCode ? 10 : 0) });
        hits.sort((a, b) => b.score - a.score); hits.splice(3);
      });
      if (!allowed) continue;
      scanned++;
      if (matched.size >= minMatched) {
        const all = matched.size === searchTokens.length, result = { session, hits, score: matched.size * 100 + (phrase ? 40 : 0) + (slug && session.slug === slug ? 25 : 0) + (code ? 10 : 0) };
        const list = all ? full : partial;
        if (all) complete++;
        list.push(result); list.sort(order); list.splice(limit);
      }
      if (!options.all && scanned >= 300 && complete >= limit) break;
    }
    return { full, partial };
  };
  let { full, partial } = runSearch(tokens);
  let cjkFallback = false;
  if (!full.length && !partial.length && tokens.length === 1 && /^[\u4e00-\u9fff]{4,24}$/u.test(query)) {
    const bigrams = [...new Set(Array.from({ length: query.length - 1 }, (_, i) => query.slice(i, i + 2)))];
    ({ full, partial } = runSearch(bigrams, Math.max(2, Math.ceil(bigrams.length * 0.5))));
    cjkFallback = Boolean(full.length || partial.length);
  }
  const results = full.length ? full : partial;
  if (!results.length) return '未在本地历史对话中找到匹配内容。';
  let output = `# 历史回溯${cjkFallback ? '（长词自动拆解命中）' : full.length ? '' : '（部分关键词命中）'}\n`;
  for (const { session, hits } of results) {
    const start = Math.min(...hits.map(h => h.step)), end = Math.max(...hits.map(h => h.step));
    const hint = `\n> 查看完整上下文: chat ${session.id.slice(0, 8)} --range ${start}-${end}\n`;
    let section = `\n## ${session.id.slice(0, 8)} · ${new Date(session.ts).toISOString().slice(0, 10)} · ${session.slug || 'global'}\n`;
    for (const hit of hits) section += `\n### 步 ${hit.step} · ${hit.label.slice(0, 160)}\n${hit.text}\n`;
    if (output.length + section.length + hint.length > 6499) break;
    output += section + hint;
  }
  return output;
}
const LONG_CHAT = '\n...（内容较长已截断，可用 --range <起-止> 分段查看，或用 --out <路径.md> 完整导出）';
export function chat(home, cfg, args, env = process.env) {
  const { options, rest } = parseArgs(args, ['--range', '--out']);
  if (rest.length !== 1) throw new Error('请提供一个会话 ID 或前缀');
  const prefix = rest[0].toLowerCase();
  if (!/^[a-f0-9-]{1,64}$/.test(prefix)) throw new Error('会话 ID 或前缀格式无效');
  let range = [0, Infinity];
  if (options.range) {
    const match = options.range.match(/^(\d+)(?:-(\d+))?$/);
    if (!match || !Number.isSafeInteger(Number(match[1])) || !Number.isSafeInteger(Number(match[2] ?? match[1])) || Number(match[1]) > Number(match[2] ?? match[1])) throw new Error('步数范围格式应为 起-止，例如 10-20');
    range = [Number(match[1]), Number(match[2] ?? match[1])];
  }
  const session = collectSessions(home, cfg, env).find(s => s.id.toLowerCase().startsWith(prefix));
  if (!session) throw new Error('未找到对应的历史会话');
  let text = `# 历史会话 ${session.id} · ${new Date(session.ts).toISOString().slice(0, 10)} · ${session.slug || 'global'}\n`, long = false;
  const allowed = scanSession(home, cfg, session, { range }, block => {
    let body = block.text;
    if (block.isCode && !body.includes('```')) body = `\`\`\`\n${body}\n\`\`\``;
    const part = `\n## 步 ${block.step} · ${block.label}\n${body}\n`;
    if (options.out) text += part;
    else { long ||= text.length + part.length > 9999 - LONG_CHAT.length; text = (text + part).slice(0, 9999 - LONG_CHAT.length); }
  });
  if (!allowed) throw new Error('该会话已标记为无痕（#nomem），不可读取或导出');
  if (!options.out) return text + (long ? LONG_CHAT : '');
  const dest = path.resolve(options.out), relative = path.relative(home, dest);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) throw new Error('导出文件必须位于记忆数据目录之外');
  atomicWrite(dest, text);
  return `已导出干净会话记录至 ${dest}`;
}
