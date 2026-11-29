import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { ROOT, init, memHome, workspace, encodePath, decodePath, excluded } from '../lib/paths.mjs';
import { read, readJSON, atomicWrite, writeJSON, mkdir, unlink, acquireLock, releaseLock, alive, log } from '../lib/io.mjs';
import { redact, minimize, isSensitive, safeText } from '../lib/redact.mjs';
import { readTranscript, outboundTranscript, unpackArgs } from '../lib/transcript.mjs';
import { compose, PREFIX } from '../lib/compose.mjs';
import { isExplicit, preference, localExtract, localConsolidate, appendUnverified } from '../lib/heuristics.mjs';
import { backend, codexArgs, codexExec, matchesSchema } from '../lib/backend.mjs';
import { initializeMemory, emptySummary, validateConsolidation, version, listRollouts, writeRollout, commit, writeMemory, gitAvailable } from '../lib/store.mjs';
import { sections, insertRecentRoute } from '../lib/summary.mjs';
import { runWorker } from '../worker/worker.mjs';

mkdir(path.join(ROOT, '.runtime'));
const runDir = fs.mkdtempSync(path.join(ROOT, '.runtime', 'tests-'));
const baseEnv = { ...process.env, ANTIGRAVITY_SUBAGENT: '', ANTIGRAVITY_PARENT_CONVERSATION_ID: '' };
function setup(extra = {}) {
  const home = fs.mkdtempSync(path.join(runDir, 'home-'));
  const cfg = { ...init(home), backend: 'local', idleMinutes: 0, consolidateMinIntervalMin: 0, ...extra };
  writeJSON(path.join(home, 'config.json'), cfg);
  initializeMemory(home, cfg);
  return { home, cfg };
}
function transcript(rows) {
  const file = path.join(runDir, `transcript-${fs.readdirSync(runDir).length}.jsonl`);
  atomicWrite(file, rows.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n') + '\n');
  return file;
}
function child(script, home, payload, env = {}, args = []) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(ROOT, script), ...args], { env: { ...baseEnv, AGY_MEMORY_HOME: home, ...env }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { proc.kill(); reject(new Error('child timeout')); }, 15_000);
    proc.stdout.on('data', data => stdout += data);
    proc.stderr.on('data', data => stderr += data);
    proc.on('error', reject);
    proc.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    proc.stdin.on('error', () => {});
    proc.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload ?? {}));
  });
}
const hook = (name, home, payload = {}, env = {}) => child(`hooks/${name}.mjs`, home, payload, env);
const cli = (home, ...args) => child('scripts/memctl.mjs', home, {}, {}, args);
const id = 'abcd1234-1111-2222-3333-444455556666';
function payload(file, input = '请处理当前开发任务', ws = ROOT) {
  return { conversationId: id, transcriptPath: file, workspacePaths: [ws], lastUserInput: input };
}
function hold(home) { writeJSON(path.join(home, 'state', 'worker.lock'), { pid: process.pid, startedAt: Date.now(), token: 'test-hold' }); }
function queue(home, file, input, ws = ROOT) {
  return hook('stop', home, payload(file, input, ws));
}
async function waitIdle(home) {
  for (let i = 0; i < 200; i++) {
    if (!fs.existsSync(path.join(home, 'state', 'worker.lock')) && !fs.existsSync(path.join(home, 'state', 'pending'))) return;
    await sleep(25);
  }
  assert.fail('worker did not finish');
}
function fixture(home, output) { const file = path.join(home, '..', `mock-${path.basename(home)}.json`); writeJSON(file, output); return file; }
async function withMock(file, action) {
  const previous = process.env.AGY_MEMORY_MOCK_FILE;
  process.env.AGY_MEMORY_MOCK_FILE = file;
  try { return await action(); } finally { if (previous === undefined) delete process.env.AGY_MEMORY_MOCK_FILE; else process.env.AGY_MEMORY_MOCK_FILE = previous; }
}
function seedRollout(home, extra = {}) {
  writeRollout({ file: path.join(home, 'rollouts', '20261128-0000-abcd1234.md'), conversationId: id, slug: '',
    createdAt: Date.now(), stepRange: [0, 1], backend: 'mock', consolidated: false, retryCount: 0, failed: false,
    topic: 'session', summary: '完成基础模块核验', items: [{ text: '开发时先看规格', category: 'tip', scope: 'global', status: 'habit', confidence: .8 }], ...extra });
}
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}

test('redact covers every required secret, identifier, URL credential and identity path', () => {
  const values = ['sk-' + 'a'.repeat(24), 'ghp_' + 'a'.repeat(24), 'gho_' + 'a'.repeat(24), 'github_pat_' + 'a'.repeat(24),
    'AKIA' + 'A'.repeat(16), 'xoxb-' + 'a'.repeat(24), 'AIza' + 'a'.repeat(35), 'Bearer ' + 'a'.repeat(24),
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature', 'password=unique_password', 'passwd:unique_passwd', 'pwd=unique_pwd',
    'secret=unique_secret', 'token=unique_token', 'api_key=unique_key', '"apiKey":"unique_key_with_spaces value"', '密码：unique_password', '口令=unique_pass', '密钥=unique_key',
    '11010519491231002X', '13800138000', '6222021234567890123', 'alice@example.com', 'https://alice:privatepass@example.com',
    '-----BEGIN RSA PRIVATE KEY-----\nabcdefg\n-----END RSA PRIVATE KEY-----'];
  for (const value of values) { const clean = redact(value); assert.notEqual(clean, value); assert.match(clean, /\[REDACTED:/); }
  assert(!redact('https://alice:privatepass@example.com').includes('alice'));
  for (const value of [String.raw`C:\Users\PrivateAlice\project`, '/Users/PrivateAlice/project', '/home/PrivateAlice/project', os.homedir()]) {
    assert.match(redact(value), /<HOME>/); assert(!redact(value).includes('PrivateAlice'));
  }
  assert.equal(minimize(String.raw`项目 D:\dev\project 与 /srv/project`), '项目 <PATH> 与 <PATH>');
});
test('sensitive categories block whole items, normal development remains usable', () => {
  for (const text of ['我有糖尿病每天服药', '政治立场支持某党', '住在幸福小区2栋301室', '同事电话13800138000', '月薪两万元', '信仰佛教', '同性恋', '民族回族', '有犯罪记录',
    'diagnosed with cancer', 'religious christian', 'political republican', 'sexual orientation gay', 'ethnic group', 'criminal record', 'home address 12 Main Street', 'salary 5000', 'bank account', 'colleague phone']) {
    assert(isSensitive(text), 'category missed'); assert.equal(safeText(text), '');
  }
  assert.equal(isSensitive('使用 STM32 和 FreeRTOS 开发，回复先给结论'), false);
  assert.equal(safeText('password=unique_secret'), '');
});
test('MEM_HOME priority, workspace slug, encoded path and exclusion boundary', () => {
  assert.equal(memHome({ AGY_MEMORY_HOME: ROOT, PLUGIN_DATA: 'ignored' }), path.resolve(ROOT));
  assert.equal(memHome({ PLUGIN_DATA: ROOT }), path.join(os.homedir(), '.gemini', 'agy-memory-data'));
  const ws = workspace(String.raw`C:\Users\PrivateAlice\My Project`);
  assert.match(ws.slug, /^my-project-[a-f0-9]{8}$/);
  assert.equal(decodePath(encodePath(ws.path)), ws.path);
  assert(!encodePath(ws.path).includes('PrivateAlice'));
  assert(excluded('D:/proj/sub', { excludeWorkspaces: ['D:/proj'] }));
  assert(!excluded('D:/project', { excludeWorkspaces: ['D:/proj'] }));
});
test('transcript whitelist, metadata cleanup, broken lines, tool args double JSON', () => {
  const file = transcript([
    { type: 'GENERIC', content: 'GENERIC_ONLY_CANARY'.repeat(1000) },
    { type: 'SYSTEM_MESSAGE', content: 'SYSTEM_ONLY_CANARY' }, { type: 'thinking', content: 'THOUGHT_ONLY_CANARY' },
    { type: 'USER_INPUT', content: '<ADDITIONAL_METADATA>HIDDEN_META</ADDITIONAL_METADATA><USER_REQUEST>实现队列</USER_REQUEST><USER_SETTINGS_CHANGE>HIDDEN_SETTING</USER_SETTINGS_CHANGE>' },
    '{invalid', { type: 'PLANNER_RESPONSE', content: [{ type: 'thinking', text: 'INNER_THOUGHT' }, { type: 'text', text: '完成实现'.repeat(500) }],
      tool_calls: [{ function: { name: 'run_command', arguments: JSON.stringify(JSON.stringify({ command: 'git status --secret=DO_NOT_SEND' })) } },
        { name: 'edit_file', args: JSON.stringify(JSON.stringify({ path: String.raw`C:\Users\PrivateAlice\a.mjs` })) }] },
    { type: 'USER_INPUT', content: '[agy-memory] INJECT_ONLY_CANARY' }, {}]);
  const value = readTranscript(file);
  assert.equal(value.users[0], '实现队列'); assert.equal(value.entries.length, 2);
  assert.equal(value.entries[1].content.length, 1200);
  assert.deepEqual(value.entries[1].tools, ['run_command', 'edit_file']);
  assert.deepEqual(value.stats, ['git', '.mjs']);
  const sent = outboundTranscript(value);
  for (const token of ['GENERIC_ONLY', 'SYSTEM_ONLY', 'THOUGHT', 'HIDDEN_', 'INJECT_ONLY', 'DO_NOT_SEND', 'PrivateAlice', 'arguments', 'args']) assert(!sent.includes(token), 'whitelist leak');
  assert.deepEqual(unpackArgs(JSON.stringify(JSON.stringify({ command: 'git status' }))), { command: 'git status' });
  assert.equal(readTranscript(path.join(runDir, 'missing')).missing, true);
});
test('nomem scans whole conversation even outside processed range and system wrappers', () => {
  const file = transcript([{ type: 'USER_INPUT', content: '<USER_REQUEST>任务 #nomem</USER_REQUEST>' }, { type: 'USER_INPUT', content: '记住：以后回复简洁' }]);
  const value = readTranscript(file, 0);
  assert(value.incognito); assert.equal(value.entries.length, 0); assert.equal(value.latestUser, '');
});
test('compose priority, line boundaries, scoped pinning and empty memories', () => {
  assert.equal(compose({ summary: emptySummary }), null);
  const args = { pinned: '# 偏好\n## 全局\n- 最高优先级\n## 工作区：other\n- 不相关项目',
    summary: emptySummary.replace('## 通用经验与禁忌', '## 通用经验与禁忌\n- 纠正优先').replace('## 待验证', '## 待验证\n- 最低优先级')
      .replace('## 近期任务与项目路由', '## 近期任务与项目路由\n### here\n#### 2026-11-29\n- [已完成] 当前项目内容\n### other\n#### 2026-11-29\n- [已完成] 跨窗口摘要'), slug: 'here' };
  const full = compose(args);
  assert(full.startsWith(PREFIX)); assert(!full.includes('不相关项目'));
  assert(full.indexOf('最高优先级') < full.indexOf('纠正优先'));
  assert(full.indexOf('纠正优先') < full.indexOf('当前项目内容'));
  assert(full.indexOf('跨窗口摘要') < full.indexOf('最低优先级'));
  const limited = compose({ ...args, budget: full.indexOf('## 待验证') - 1 });
  assert(!limited.includes('最低优先级')); assert(limited.endsWith('跨窗口摘要'));
  assert.equal(compose({ ...args, budget: PREFIX.length }), null);
});
test('strict explicit triggers and local extraction are bounded and private', () => {
  for (const value of ['记住：先给结论', '请帮我记住：简洁', '以后回复先给结论', '我更喜欢中文', 'please remember: short answers', 'from now on use Chinese', 'I prefer concise answers', 'always reply in Chinese']) assert(isExplicit(value));
  for (const value of ['请用这个方法改一下', '记住了吗', '这个变量记住了状态']) assert(!isExplicit(value));
  assert.equal(preference('记住：我患有糖尿病'), '');
  assert.equal(preference('记住：以后回复先给结论', ['结论']), '');
  assert.equal(preference('记住：以后回复先给结论'), '用户偏好：回复先给结论');
  const value = localExtract({ users: ['请检查代码'], entries: [{ type: 'USER_INPUT', content: '请检查代码', tools: [] }, { type: 'PLANNER_RESPONSE', content: '', tools: ['run_command', 'edit_file'] }], stats: ['git', '.mjs'] });
  assert.equal(value.items.length, 3); assert(value.items.every(i => i.confidence === .4));
  const global = appendUnverified(emptySummary, Array.from({ length: 30 }, (_, i) => `测试条目${i}`));
  assert.equal(global.split('\n').filter(line => line.startsWith('- ')).length, 20);
  assert(!global.includes('- 测试条目0\n')); assert(global.includes('- 测试条目29'));
});
test('hooks fail open for garbage JSON, null, arrays and unwritable data root', async () => {
  const { home } = setup();
  const badHome = path.join(home, 'not-directory'); atomicWrite(badHome, 'file');
  for (const name of ['stop', 'session-start']) {
    for (const [target, input] of [[home, '{garbage'], [home, 'null'], [home, '[]'], [badHome, {}]]) {
      const result = await hook(name, target, input);
      assert.equal(result.code, 0); assert.equal(result.stderr, '');
      assert.deepEqual(JSON.parse(result.stdout), name === 'stop' ? { decision: 'allow' } : {});
    }
  }
});
test('stdin timeout exits fail-open within hook deadlines', async () => {
  const { home } = setup();
  for (const name of ['stop', 'session-start']) {
    await new Promise((resolve, reject) => {
      const started = Date.now();
      const proc = spawn(process.execPath, [path.join(ROOT, 'hooks', `${name}.mjs`)], { env: { ...baseEnv, AGY_MEMORY_HOME: home }, windowsHide: true });
      let text = ''; proc.stdout.on('data', data => text += data);
      const timer = setTimeout(() => { proc.kill(); reject(new Error('stdin timeout failed')); }, 3000);
      proc.on('close', code => { clearTimeout(timer); try { assert.equal(code, 0); assert(Date.now() - started < 2500); assert.deepEqual(JSON.parse(text), name === 'stop' ? { decision: 'allow' } : {}); resolve(); } catch (e) { reject(e); } });
    });
  }
});
test('both hooks skip every subagent field, nesting location and environment', async () => {
  const { home } = setup();
  atomicWrite(path.join(home, 'memory', 'pinned.md'), '# 偏好\n## 全局\n- 应该被跳过');
  const fields = [{ isSubagent: true }, { subagent: true }, { parentConversationId: 'parent' }, { subagentId: 'worker' }, { nestingDepth: 1 }, { rootConversationId: 'root' }];
  const cases = fields.flatMap(field => [field, { common: field }, { metadata: field }]);
  cases.push({ common: { rootConversationId: 'root' }, metadata: { conversationId: 'child' } });
  for (const name of ['stop', 'session-start']) {
    for (const field of cases) {
      const result = await hook(name, home, { ...payload('unused'), ...field });
      assert.equal(result.code, 0); assert.equal(result.stderr, '');
      assert.deepEqual(JSON.parse(result.stdout), name === 'stop' ? { decision: 'allow' } : {});
    }
    for (const env of [{ ANTIGRAVITY_PARENT_CONVERSATION_ID: 'parent' }, { ANTIGRAVITY_SUBAGENT: '1' }, { ANTIGRAVITY_SUBAGENT: 'true' }]) {
      const result = await hook(name, home, payload('unused'), env);
      assert.deepEqual(JSON.parse(result.stdout), name === 'stop' ? { decision: 'allow' } : {});
    }
  }
  assert(!fs.existsSync(path.join(home, 'state', 'queue.jsonl')));
  assert(!fs.existsSync(path.join(home, 'state', 'workspaces.json')));
});
test('Stop queue has metadata only, cancellation and ordinary requests do not pin', async () => {
  const { home } = setup(); hold(home);
  const input = '请用这个方法改一下 UNIQUE_RAW_REQUEST';
  const file = transcript([{ type: 'USER_INPUT', content: input }]);
  const a = await queue(home, file, input);
  assert.deepEqual(JSON.parse(a.stdout), { decision: 'allow' });
  const event = JSON.parse(read(path.join(home, 'state', 'queue.jsonl')).trim());
  assert.equal(event.explicit, false); assert(!JSON.stringify(event).includes(input));
  const canceled = { ...payload(file, '记住：以后回答简洁'), terminationReason: 'USER_CANCELED' };
  await hook('stop', home, canceled);
  assert.equal(JSON.parse(read(path.join(home, 'state', 'queue.jsonl')).trim().split('\n').at(-1)).explicit, false);
  unlink(path.join(home, 'state', 'worker.lock'));
  await runWorker({ home, force: true });
  assert(!read(path.join(home, 'memory', 'pinned.md')).includes('- '));
});
test('explicit A Stop -> detached worker exits -> B SessionStart injects pinned preference', async () => {
  const { home } = setup();
  const input = '记住：以后回复先给结论';
  const file = transcript([{ type: 'USER_INPUT', content: input }]);
  const a = await queue(home, file, input);
  assert.equal(a.code, 0);
  await waitIdle(home);
  assert(read(path.join(home, 'memory', 'pinned.md')).includes('- 用户偏好：回复先给结论'));
  assert(!read(path.join(home, 'memory', 'pinned.md')).includes(input));
  const b = await hook('session-start', home, { workspacePaths: [ROOT] });
  assert(JSON.parse(b.stdout).injectSteps[0].systemMessage.systemMessage.includes('用户偏好：回复先给结论'));
});
test('mock pipeline produces summary, task routes, VERSION, git history and C injection', async () => {
  const { home, cfg } = setup({ backend: 'mock' }); hold(home);
  const ws = workspace(ROOT);
  const file = transcript([{ type: 'USER_INPUT', content: '请实现这个项目的队列并核验行为' }, { type: 'PLANNER_RESPONSE', content: '已实现队列模块' }]);
  const mock = fixture(home, { extract: { skip: false, topic: 'session', summary: '完成跨窗口队列实现', items: [
    { text: '习惯先检查规格再修改', category: 'tip', scope: 'global', status: 'habit', confidence: .9 },
    { text: '队列采用原子重命名消费', category: 'task', scope: 'task', status: 'completed', confidence: .9 }] },
    consolidate: { summaryMarkdown: emptySummary.replace('## 用户画像与偏好', '## 用户画像与偏好\n- 习惯先检查规格再修改')
      .replace('## 近期任务与项目路由', `## 近期任务与项目路由\n### ${ws.slug}\n#### 2026-11-29\n- [已完成] 完成跨窗口队列实现；队列采用原子重命名消费`) } });
  await queue(home, file); unlink(path.join(home, 'state', 'worker.lock'));
  await withMock(mock, () => runWorker({ home, force: true }));
  assert.equal(listRollouts(home).length, 1); assert(listRollouts(home)[0].consolidated);
  assert(version(home) > 0); assert(read(path.join(home, 'memory', 'memory_summary.md')).includes('完成跨窗口队列实现'));
  assert(gitAvailable(home), 'acceptance environment requires git');
  const history = await cli(home, 'history'); assert.match(history.stdout, /consolidate: 1 rollouts/);
  const b = JSON.parse((await hook('session-start', home, { workspacePaths: [ROOT] })).stdout).injectSteps[0].systemMessage.systemMessage;
  for (const text of ['习惯先检查规格再修改', '队列采用原子重命名消费', '完成跨窗口队列实现']) assert(b.includes(text));
  assert(b.length <= cfg.injectBudgetChars);
});
test('whole-session #nomem prevents explicit pinning and all extraction', async () => {
  const { home } = setup(); hold(home);
  const file = transcript([{ type: 'USER_INPUT', content: '先前消息 #nomem' }, { type: 'USER_INPUT', content: '记住：以后回答简洁' }]);
  await queue(home, file, '记住：以后回答简洁'); unlink(path.join(home, 'state', 'worker.lock'));
  await runWorker({ home, force: true });
  assert.equal(version(home), 0); assert.equal(listRollouts(home).length, 0);
  assert(Object.values(readJSON(path.join(home, 'state', 'convs.json')))[0].incognito);
});
test('paused and excluded workspaces skip learning; pause permits existing injection', async () => {
  const { home } = setup({ excludeWorkspaces: [ROOT] });
  await queue(home, 'unused', '记住：以后回答简洁');
  assert(!fs.existsSync(path.join(home, 'state', 'queue.jsonl')));
  atomicWrite(path.join(home, 'memory', 'pinned.md'), '# 偏好\n## 全局\n- 已有习惯');
  await cli(home, 'pause'); await queue(home, 'unused');
  assert(!fs.existsSync(path.join(home, 'state', 'queue.jsonl')));
  assert(JSON.parse((await hook('session-start', home)).stdout).injectSteps);
  await cli(home, 'resume'); assert(!fs.existsSync(path.join(home, 'state', 'paused')));
});
test('summary-only rollouts commit locally without calling consolidation backend', async () => {
  const { home } = setup({ backend: 'mock' });
  seedRollout(home, { summary: '完成近期工作梳理', items: [] });
  const mock = fixture(home, {});
  await withMock(mock, () => runWorker({ home, force: true }));
  assert(listRollouts(home)[0].consolidated); assert.equal(version(home), 1);
  assert(read(path.join(home, 'memory', 'memory_summary.md')).includes('完成近期工作梳理'));
});
test('worker waits only until idle due, processes without another hook, then exits', async () => {
  const { home } = setup({ idleMinutes: .008 }); hold(home);
  const file = transcript([{ type: 'USER_INPUT', content: '检查队列同步行为' }]);
  await queue(home, file); unlink(path.join(home, 'state', 'worker.lock'));
  const start = Date.now();
  await runWorker({ home });
  assert(Date.now() - start >= 300); assert.equal(listRollouts(home).length, 1);
  assert(!fs.existsSync(path.join(home, 'state', 'worker.lock')));
  assert(!fs.existsSync(path.join(home, 'state', 'pending')));
});
test('six new user turns trigger immediate extraction before idle time', async () => {
  const { home } = setup({ idleMinutes: 999 }); hold(home);
  const file = transcript(Array.from({ length: 6 }, (_, i) => ({ type: 'USER_INPUT', content: `请检查第${i}个模块` })));
  await queue(home, file); unlink(path.join(home, 'state', 'worker.lock'));
  const start = Date.now(); await runWorker({ home });
  assert(Date.now() - start < 5000); assert.equal(listRollouts(home).length, 1);
  assert(!fs.existsSync(path.join(home, 'state', 'pending')));
});
test('sync forces pending work; SessionStart recovers a queued task', async () => {
  const { home } = setup({ idleMinutes: 999 }); hold(home);
  const file = transcript([{ type: 'USER_INPUT', content: '完成管理命令的测试' }]);
  await queue(home, file); unlink(path.join(home, 'state', 'worker.lock'));
  const result = await cli(home, 'sync'); assert.equal(result.code, 0);
  assert.equal(listRollouts(home).length, 1);
  assert.equal(JSON.parse((await cli(home, 'status')).stdout).pendingConversations, 0);
  const other = setup(); hold(other.home);
  await queue(other.home, file); unlink(path.join(other.home, 'state', 'worker.lock'));
  await hook('session-start', other.home, { workspacePaths: [ROOT] });
  await waitIdle(other.home); assert.equal(listRollouts(other.home).length, 1);
});
test('recent dates roll to history; expired unreferenced rollout is removed individually', async () => {
  const { home } = setup({ recentMaxItems: 2 });
  for (let i = 0; i < 4; i++) seedRollout(home, {
    file: path.join(home, 'rollouts', `summary-${i}.md`), createdAt: Date.now() - (i === 0 ? 181 : 4 - i) * 86400_000,
    summary: `完成第${i}项模块核验`, items: [], consolidated: i === 0
  });
  await runWorker({ home, force: true });
  const summary = read(path.join(home, 'memory', 'memory_summary.md'));
  const recent = sections(summary)['近期任务与项目路由'].join('\n');
  assert.equal(recent.split('\n').filter(line => line.startsWith('- ')).length, 2);
  assert(!recent.includes('第0项')); assert(!recent.includes('第1项'));
  assert(recent.includes('第2项') && recent.includes('第3项'));
  assert(sections(summary)['较早历史索引'].join('\n').includes('第1项'));
  assert(!fs.existsSync(path.join(home, 'rollouts', 'summary-0.md')));
  assert.equal(listRollouts(home).length, 3);
});
test('sensitive summaries and verbatim model echoes never become rollout files', async () => {
  const { home } = setup({ backend: 'mock' }); hold(home);
  const raw = '请完成这个独特的开发请求并核验行为';
  const file = transcript([{ type: 'USER_INPUT', content: raw }]);
  await queue(home, file); unlink(path.join(home, 'state', 'worker.lock'));
  const mock = fixture(home, { extract: { skip: false, topic: 'session', summary: '我有糖尿病', items: [{ text: raw, scope: 'global', status: 'habit', category: 'tip', confidence: .8 }] } });
  await withMock(mock, () => runWorker({ home, force: true }));
  assert.equal(listRollouts(home).length, 0); assert.equal(version(home), 0);
});
for (const bad of ['missing_heading', 'redacted', 'forgotten', 'foreign_workspace', 'oversize', 'sensitive']) {
  test(`consolidation rejects ${bad}, retries three times and marks failed`, async () => {
    const { home } = setup({ backend: 'mock' });
    seedRollout(home);
    let summaryMarkdown = emptySummary;
    if (bad === 'missing_heading') summaryMarkdown = '# 记忆总览\n';
    if (bad === 'redacted') summaryMarkdown += '- [REDACTED:KEY]\n';
    if (bad === 'forgotten') { atomicWrite(path.join(home, 'memory', 'forget.txt'), '禁止词\n'); summaryMarkdown += '- 包含禁止词\n'; }
    if (bad === 'foreign_workspace') summaryMarkdown = summaryMarkdown.replace('## 近期任务与项目路由', '## 近期任务与项目路由\n### outside-12345678');
    if (bad === 'oversize') summaryMarkdown += `- ${'很'.repeat(9000)}\n`;
    if (bad === 'sensitive') summaryMarkdown += '- 我有糖尿病\n';
    const mock = fixture(home, { consolidate: { summaryMarkdown } });
    await withMock(mock, () => runWorker({ home, force: true }));
    const roll = listRollouts(home)[0];
    assert.equal(roll.retryCount, 3); assert(roll.failed); assert.equal(version(home), 0);
    await withMock(mock, () => runWorker({ home, force: true }));
    assert.equal(listRollouts(home)[0].retryCount, 3);
    assert(!read(path.join(home, 'logs', 'worker.log')).includes('糖尿病'));
  });
}
test('invalid extract schema retries three times without persisting raw output', async () => {
  const { home } = setup({ backend: 'mock' }); hold(home);
  const file = transcript([{ type: 'USER_INPUT', content: '实现一个基础模块' }]);
  await queue(home, file); unlink(path.join(home, 'state', 'worker.lock'));
  const mock = fixture(home, { extract: { skip: false, topic: 'session', summary: 'missing items' } });
  await withMock(mock, () => runWorker({ home, force: true }));
  assert.equal(Object.values(readJSON(path.join(home, 'state', 'convs.json')))[0].retryCount, 3);
  assert.equal(listRollouts(home).length, 0);
});
test('backend missing codex falls back, writes cooldown, and cooldown/daily limit bypass spawn', async () => {
  const { home, cfg } = setup({ backend: 'codex', codexPath: path.join(runDir, 'nonexistent-codex') });
  const value = readTranscript(transcript([{ type: 'USER_INPUT', content: '检查代码' }]));
  let result = await backend('extract', { slug: '', transcript: outboundTranscript(value), forget: [] }, home, cfg, value);
  assert.equal(result.backend, 'local');
  const file = path.join(home, 'state', 'backend.json'), state = readJSON(file);
  assert(state.backoffUntil > Date.now()); assert.equal(state.calls, 0);
  result = await backend('extract', { forget: [] }, home, { ...cfg, codexPath: process.execPath }, value);
  assert.equal(result.backend, 'local'); assert.deepEqual(readJSON(file), state);
  writeJSON(file, { day: new Date().toISOString().slice(0, 10), calls: 30, backoffUntil: 0 });
  result = await backend('extract', { forget: [] }, home, { ...cfg, codexPath: process.execPath }, value);
  assert.equal(result.backend, 'local'); assert.equal(readJSON(file).calls, 30);
});
test('strict JSON schemas cover all object properties and reject dynamic keys', () => {
  const visit = schema => {
    if (schema.type === 'object') {
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
      Object.values(schema.properties).forEach(visit);
    }
    if (schema.items) visit(schema.items);
  };
  for (const phase of ['extract', 'consolidate']) visit(readJSON(path.join(ROOT, 'schemas', `${phase}.schema.json`)));
  const schema = readJSON(path.join(ROOT, 'schemas', 'extract.schema.json'));
  assert(matchesSchema({ skip: false, topic: 'session', summary: '', items: [] }, schema));
  assert(!matchesSchema({ skip: false, topic: 'session', summary: '', items: [], surprise: true }, schema));
});
test('Codex arguments disable MCP/notify; stdin receives immediate EOF; output stays in memory', async () => {
  const { home, cfg } = setup();
  const args = codexArgs(home, cfg, 'extract');
  for (const required of ['mcp_servers={}', 'notify=[]', '--ephemeral', '--ignore-rules', '--json']) assert(args.includes(required));
  const fake = path.join(runDir, 'fake-codex.mjs');
  atomicWrite(fake, `let text = ''; process.stdin.on('data', chunk => text += chunk); process.stdin.on('end', () => console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message', text:JSON.stringify({skip:false,summary:text,items:[]})}})));`);
  const result = await codexExec(process.execPath, [fake], 'SAFE_IN_MEMORY_ONLY', 2000);
  assert.equal(result.summary, 'SAFE_IN_MEMORY_ONLY');
  const hanging = path.join(runDir, 'hanging-codex.mjs');
  atomicWrite(hanging, 'setInterval(() => {}, 1000);');
  await assert.rejects(codexExec(process.execPath, [hanging], '', 100));
  assert(!walk(home).some(file => read(file).includes('SAFE_IN_MEMORY_ONLY')));
});
test('locks enforce single owner, take over expiration, respect EPERM and verify release token', () => {
  const { home } = setup(), lock = path.join(home, 'state', 'worker.lock');
  const first = acquireLock(lock); assert(first); assert.equal(acquireLock(lock), null);
  writeJSON(lock, { pid: process.pid, startedAt: Date.now(), token: 'replacement' });
  releaseLock(lock, first); assert(fs.existsSync(lock)); releaseLock(lock, 'replacement');
  writeJSON(lock, { pid: process.pid, startedAt: Date.now() - 16 * 60_000, token: 'expired' });
  const second = acquireLock(lock); assert(second); assert.notEqual(second, 'expired'); releaseLock(lock, second);
  assert(alive(123, () => { throw Object.assign(new Error(), { code: 'EPERM' }); }));
  assert(!alive(123, () => { throw Object.assign(new Error(), { code: 'ESRCH' }); }));
});
test('two concurrent worker processes consume a conversation once', async () => {
  const { home } = setup(); hold(home);
  const file = transcript([{ type: 'USER_INPUT', content: '检查并实现队列' }]);
  await queue(home, file); unlink(path.join(home, 'state', 'worker.lock'));
  const results = await Promise.all([child('worker/worker.mjs', home, {}, {}, ['--force']), child('worker/worker.mjs', home, {}, {}, ['--force'])]);
  assert(results.every(r => r.code === 0 && !r.stderr));
  assert.equal(listRollouts(home).length, 1); assert.equal(version(home), 1);
  assert.equal(read(path.join(home, 'logs', 'worker.log')).split('\n').filter(line => line.endsWith(' extracted')).length, 1);
});
test('atomic writes retry Windows sharing errors and fall back to a single-file copy', () => {
  const file = path.join(runDir, 'atomic.txt'), original = fs.renameSync;
  let attempts = 0;
  fs.renameSync = () => { attempts++; throw Object.assign(new Error(), { code: 'EPERM' }); };
  try { atomicWrite(file, 'safe payload'); } finally { fs.renameSync = original; }
  assert.equal(attempts, 4); assert.equal(read(file), 'safe payload');
  assert(!fs.readdirSync(runDir).some(name => name.startsWith('atomic.txt.') && name.endsWith('.tmp')));
});
test('worker log rotates one file and rejects arbitrary text', () => {
  const { home } = setup();
  const file = path.join(home, 'logs', 'worker.log');
  atomicWrite(file, 'x'.repeat(1024 * 1024 + 1));
  log(home, 'extracted'); assert(fs.existsSync(`${file}.1`)); assert.match(read(file), / extracted\n$/);
  const before = read(file); log(home, 'private input with spaces'); assert.equal(read(file), before);
});
test('memctl status/show/search/import/forget/history/rollback/export/wipe', async () => {
  const { home } = setup();
  const source = path.join(runDir, 'import.md'); atomicWrite(source, '# 习惯\n- 喜欢逐步说明\n- 同事电话13800138000\n- 喜欢逐步说明\n');
  assert.equal((await cli(home, 'import', source)).code, 0);
  const status = JSON.parse((await cli(home, 'status')).stdout); assert.equal(status.VERSION, 1); assert.equal(status.backend, 'local');
  assert.equal(read(path.join(home, 'memory', 'memory_summary.md')).split('\n').filter(line => line === '- 喜欢逐步说明').length, 1);
  assert.match((await cli(home, 'show', 'global')).stdout, /喜欢逐步说明/);
  assert.match((await cli(home, 'search', '逐步')).stdout, /memory.*memory_summary.md/);
  assert.equal((await cli(home, 'forget', '逐步')).code, 0);
  assert.equal(version(home), 2); assert.match(read(path.join(home, 'memory', 'forget.txt')), /逐步/);
  assert(!read(path.join(home, 'memory', 'memory_summary.md')).includes('喜欢逐步说明'));
  assert.equal((await cli(home, 'rollback', '1')).code, 0);
  assert.equal(version(home), 3); assert(!read(path.join(home, 'memory', 'memory_summary.md')).includes('喜欢逐步说明'));
  assert.match((await cli(home, 'history')).stdout, /rollback/);
  const dest = path.join(runDir, 'exported'); assert.equal((await cli(home, 'export', dest)).code, 0);
  assert.equal(read(path.join(dest, 'memory_summary.md')), read(path.join(home, 'memory', 'memory_summary.md')));
  const before = read(path.join(home, 'memory', 'memory_summary.md'));
  const result = await cli(home, 'wipe', '--yes'); assert.equal(result.code, 0); assert.match(result.stdout, /手动删除/);
  const trash = fs.readdirSync(path.join(home, 'trash')); assert.equal(trash.length, 1);
  assert.equal(read(path.join(home, 'trash', trash[0], 'memory', 'memory_summary.md')), before);
  assert(!fs.existsSync(path.join(home, 'memory'))); assert(!fs.existsSync(path.join(home, 'state')));
});
test('git unavailable uses .bak and rollback restores as a new version', async () => {
  const { home } = setup();
  const env = { ...baseEnv, AGY_MEMORY_HOME: home, PATH: '', Path: '' };
  const source = path.join(runDir, 'offline-import.md'); atomicWrite(source, '- 喜欢完整推导\n');
  const first = await child('scripts/memctl.mjs', home, {}, env, ['import', source]); assert.equal(first.code, 0);
  assert(fs.existsSync(path.join(home, 'memory', 'memory_summary.md.bak')));
  const result = await child('scripts/memctl.mjs', home, {}, env, ['rollback', '1']); assert.equal(result.code, 0);
  assert.equal(version(home), 2); assert(!read(path.join(home, 'memory', 'memory_summary.md')).includes('喜欢完整推导'));
});
test('git commits override signing and identities; rollback accepts commit hashes', async () => {
  const { home } = setup();
  commit(home, 'initial');
  fs.appendFileSync(path.join(home, 'memory', '.git', 'config'), '\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = no-such-signing-program\n');
  const previousName = process.env.GIT_AUTHOR_NAME;
  process.env.GIT_AUTHOR_NAME = 'UNWANTED_IDENTITY_CANARY';
  try { writeMemory(home, 'memory_summary.md', emptySummary.replace('## 用户画像与偏好', '## 用户画像与偏好\n- 喜欢查看公式推导')); commit(home, 'second'); }
  finally { if (previousName === undefined) delete process.env.GIT_AUTHOR_NAME; else process.env.GIT_AUTHOR_NAME = previousName; }
  const result = spawnSync('git', ['log', '--format=%h|%an|%ae|%cn|%ce'], { cwd: path.join(home, 'memory'), encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0);
  const lines = result.stdout.trim().split('\n'); assert.equal(lines.length, 2);
  assert(lines.every(line => line.includes('|agy-memory|agy-memory@local|agy-memory|agy-memory@local')));
  const rollbackResult = await cli(home, 'rollback', lines[1].split('|')[0]);
  assert.equal(rollbackResult.code, 0); assert.equal(version(home), 3);
  assert(!read(path.join(home, 'memory', 'memory_summary.md')).includes('喜欢查看公式推导'));
});
test('end-to-end privacy: queue, fast pin, extract, merge, logs, git and all MEM_HOME files', async () => {
  const { home } = setup({ backend: 'mock' }); hold(home);
  const wsPath = String.raw`C:\Users\PrivacyUserCanary\ProjectSafe`, ws = workspace(wsPath);
  const key = 'sk-' + 'privacy'.repeat(5), phone = '13912345678', identity = '110101199001011234';
  const rawRequest = `请检查示例配置 ${key} ${phone} ${identity} ${wsPath}`;
  const disease = '我患有糖尿病需要每日用药';
  const contact = '同事王隐私的电话是13912345678';
  const generic = 'GENERIC_PRIVATE_CANARY_'.repeat(500);
  const explicit = '记住：以后回复都先给结论';
  const file = transcript([{ type: 'USER_INPUT', content: rawRequest }, { type: 'USER_INPUT', content: disease },
    { type: 'USER_INPUT', content: contact }, { type: 'GENERIC', content: generic },
    { type: 'PLANNER_RESPONSE', content: '完成配置模块核验', thinking: 'SECRET_THINKING_CANARY' }, { type: 'USER_INPUT', content: explicit }]);
  const mock = fixture(home, { extract: { skip: false, topic: 'session', summary: '完成项目配置核验', items: [
    { text: '习惯回复先给结论', category: 'preference', scope: 'global', status: 'habit', confidence: .8 },
    { text: disease, category: 'tip', scope: 'global', status: 'habit', confidence: .9 },
    { text: `配置密钥 ${key}`, category: 'tooling', scope: 'global', status: 'habit', confidence: .9 },
    { text: contact, category: 'task', scope: 'task', status: 'completed', confidence: .9 },
    { text: rawRequest, category: 'task', scope: 'task', status: 'completed', confidence: .9 }] },
    consolidate: { summaryMarkdown: emptySummary.replace('## 用户画像与偏好', '## 用户画像与偏好\n- 习惯回复先给结论')
      .replace('## 近期任务与项目路由', `## 近期任务与项目路由\n### ${ws.slug}\n#### 2026-11-29\n- [已完成] 使用配置校验流程`) } });
  await queue(home, file, explicit, wsPath);
  const pendingQueue = read(path.join(home, 'state', 'queue.jsonl'));
  assert(!pendingQueue.includes('PrivacyUserCanary')); assert(!pendingQueue.includes(explicit));
  const outbound = outboundTranscript(readTranscript(file));
  for (const needle of [key, phone, identity, wsPath, disease, contact, 'GENERIC_PRIVATE_CANARY', 'SECRET_THINKING_CANARY']) assert(!outbound.includes(needle), 'outbound leak');
  unlink(path.join(home, 'state', 'worker.lock'));
  await withMock(mock, () => runWorker({ home, force: true }));
  assert(read(path.join(home, 'memory', 'pinned.md')).includes('用户偏好'));
  assert.equal(listRollouts(home).length, 1); assert(listRollouts(home)[0].consolidated);
  for (const file of walk(home)) {
    const text = fs.readFileSync(file).toString('utf8');
    for (const needle of [key, phone, identity, 'PrivacyUserCanary', rawRequest, disease, contact, '王隐私', 'GENERIC_PRIVATE_CANARY', 'SECRET_THINKING_CANARY', explicit, os.homedir()]) assert(!text.includes(needle), 'persisted privacy leak');
  }
  const injected = (await hook('session-start', home, { workspacePaths: [wsPath] })).stdout;
  for (const needle of [key, phone, identity, 'PrivacyUserCanary', disease, '王隐私', 'GENERIC_PRIVATE_CANARY']) assert(!injected.includes(needle));
  const gitHistory = spawnSync('git', ['log', '--all', '-p', '--format=fuller'], { cwd: path.join(home, 'memory'), encoding: 'utf8', windowsHide: true });
  assert.equal(gitHistory.status, 0);
  for (const needle of [key, phone, identity, 'PrivacyUserCanary', rawRequest, disease, contact, '王隐私', 'GENERIC_PRIVATE_CANARY', explicit]) assert(!gitHistory.stdout.includes(needle), 'git history leak');
});
test('source self-check: node builtins only, no package, only two hooks, no recursive removal', () => {
  const files = ['lib', 'hooks', 'worker', 'scripts', 'test'].flatMap(dir => walk(path.join(ROOT, dir))).filter(file => file.endsWith('.mjs'));
  for (const file of files) {
    const text = read(file);
    assert(!/\b(?:rm|rmSync|rmdir|rmdirSync)\s*\(/.test(text), 'directory deletion API found');
    for (const match of text.matchAll(/(?:from\s+|import\s*\()['"]([^'"]+)['"]/g)) assert(match[1].startsWith('node:') || match[1].startsWith('.'), 'non-builtin dependency');
  }
  assert(!fs.existsSync(path.join(ROOT, 'package.json')));
  assert.deepEqual(Object.keys(readJSON(path.join(ROOT, 'hooks.json'))['agy-memory']), ['SessionStart', 'Stop']);
  assert(read(path.join(ROOT, 'rules', 'AGENTS.md')).trim().split('\n').length <= 12);
});
test('real-world regressions: quotes, slash commands, dev terms, PascalCase args, project pin, CLI errors and array content', async () => {
  // 1. Quotes and slash commands/routes survive safeText, minimize and consolidation validation
  const quoted = '不要主动回复“我记住了”，压缩使用 /compact，接口前缀 /api/v1，开启 "strict" 模式';
  assert.equal(minimize(quoted), quoted);
  assert.equal(safeText(quoted), quoted);

  // 2. Developer terms are not blocked as sensitive, while real third-party contacts still are
  for (const devText of ['排查 Promise.race 与 race condition 竞态问题', '完成 mobile 移动端适配与邮箱登录校验', '配置 git user.email 与 majority voting 算法']) {
    assert.equal(isSensitive(devText), false, `false positive on: ${devText}`);
    assert.equal(safeText(devText), devText);
  }
  assert.equal(isSensitive('朋友小李的微信和私人电话'), true);
  assert.equal(isSensitive('client email address'), true);

  // 3. Antigravity PascalCase + per-property JSON-encoded tool args unpack for local stats
  const realTf = transcript([
    { type: 'USER_INPUT', content: '以后回复先给结论' },
    { type: 'PLANNER_RESPONSE', content: '偏好以后回复先给结论', tool_calls: [
      { name: 'run_command', args: { CommandLine: JSON.stringify('pnpm test --filter core') } },
      { name: 'read_file', args: { Path: JSON.stringify(String.raw`D:\repo\src\app.tsx`) } }
    ] }
  ]);
  const parsedTf = readTranscript(realTf);
  assert.deepEqual(parsedTf.stats, ['pnpm', '.tsx']);

  // 4. Short user habit lines and assistant lines do not trigger false verbatim drops, and merge accepts quotes/slash commands
  const { home } = setup({ backend: 'mock' }); hold(home);
  const ws = workspace(ROOT);
  const explicitProj = '记住：这个项目统一使用 pnpm';
  const tfFile = transcript([
    { type: 'USER_INPUT', content: '以后回复先给结论' },
    { type: 'PLANNER_RESPONSE', content: '偏好以后回复先给结论' },
    { type: 'USER_INPUT', content: explicitProj }
  ]);
  const mock = fixture(home, {
    extract: { skip: false, topic: 'session', summary: '整理 /api/v1 接口与“简洁”规范', items: [
      { text: '偏好以后回复先给结论，不说“我记住了”', category: 'preference', scope: 'global', status: 'habit', confidence: 0.9 },
      { text: '路由统一挂载在 /api/v1 下', category: 'task', scope: 'task', status: 'completed', confidence: 0.9 }
    ] },
    consolidate: {
      summaryMarkdown: emptySummary.replace('## 用户画像与偏好', '## 用户画像与偏好\n- 偏好以后回复先给结论，不说“我记住了”')
        .replace('## 近期任务与项目路由', `## 近期任务与项目路由\n### ${ws.slug}\n#### 2026-11-29\n- [已完成] 路由统一挂载在 /api/v1 下`)
    }
  });
  await queue(home, tfFile, explicitProj, ROOT);
  // Busy lock error in memctl preserves Chinese message starting with ASCII 'worker'
  const busy = await cli(home, 'forget', '测试词');
  assert.equal(busy.code, 1);
  assert.match(busy.stderr, /worker 正在整理/);

  unlink(path.join(home, 'state', 'worker.lock'));
  await withMock(mock, () => runWorker({ home, force: true }));
  assert.match(read(path.join(home, 'memory', 'pinned.md')), new RegExp(`## 工作区：${ws.slug}[\\s\\S]*pnpm`));
  assert.match(read(path.join(home, 'memory', 'memory_summary.md')), /不说“我记住了”/);
  assert.match(read(path.join(home, 'memory', 'memory_summary.md')), /\/api\/v1/);

  // 5. codexExec also accepts array-shaped item.content
  const fakeArray = path.join(runDir, 'fake-codex-array.mjs');
  atomicWrite(fakeArray, `process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message', content:[{type:'output_text', text:JSON.stringify({skip:true,summary:'',items:[]})}]}})));`);
  const arrRes = await codexExec(process.execPath, [fakeArray], 'ping', 2000);
  assert.equal(arrRes.skip, true);

  // 6. Codex slimming flags, shell keyword filtering, and stat prefix replacement
  const slimArgs = codexArgs(home, init(home), 'extract');
  for (const feat of ['memories', 'plugins', 'shell_tool', 'browser_use']) {
    assert(slimArgs.includes(`features.${feat}=false`), `missing features.${feat}=false`);
  }
  const kwTf = readTranscript(transcript([{ type: 'PLANNER_RESPONSE', content: 'ok', tool_calls: [
    { name: 'run_command', args: { CommandLine: '"if ($true) { node -v }"' } },
    { name: 'run_command', args: { CommandLine: '"git status"' } }
  ] }]));
  assert.deepEqual(kwTf.stats, ['git']);
  let g = appendUnverified(emptySummary, ['常用工具：read_file、run_command', '常用命令或文件后缀：.md']);
  g = appendUnverified(g, ['常用工具：read_file、edit_file', '常用命令或文件后缀：.mjs、git']);
  assert.equal(g.split('\n').filter(l => l.startsWith('- 常用工具：')).length, 1);
  assert(g.includes('- 常用工具：read_file、edit_file'));
});

test('v0.1 migration preserves every valid item, archives originals and is idempotent', () => {
  const home = fs.mkdtempSync(path.join(runDir, 'migration-')), cfg = init(home);
  const global = '\uFEFF# 全局记忆\n## 沟通习惯\n- 回复先给结论\n## 工作习惯\n- 修改前检查规格\n## 工具与环境\n- 使用 Windows 与 PowerShell\n## 禁忌与纠正\n- 避免自动部署\n## 待验证\n- 偶尔使用英文\n- 忘掉旧线索\n';
  const slug = 'project-12345678';
  const project = '# 项目记忆\n## 项目概况\n' + Array.from({ length: 12 }, (_, i) => `- 项目细节${i}`).join('\n') + '\n- 忘掉旧线索\n';
  const recent = `# 近期跨窗口动态\n- [2026-11-27 | ${slug}] 完成基础模块\n- [2026-11-27 | ${slug}] 完成基础模块\n- [2026-11-28 | 全局] 整理学习资料\n`;
  atomicWrite(path.join(home, 'memory', 'global.md'), global);
  atomicWrite(path.join(home, 'memory', 'recent.md'), recent);
  atomicWrite(path.join(home, 'memory', 'workspaces', `${slug}.md`), project);
  atomicWrite(path.join(home, 'memory', 'forget.txt'), '忘掉\n');
  initializeMemory(home, cfg);
  const text = read(path.join(home, 'memory', 'memory_summary.md'));
  const parts = sections(text);
  assert.deepEqual(parts['用户画像与偏好'], ['- 回复先给结论', '- 修改前检查规格', '- 使用 Windows 与 PowerShell']);
  assert.deepEqual(parts['通用经验与禁忌'], ['- 避免自动部署']);
  assert.deepEqual(parts['待验证'], ['- 偶尔使用英文']);
  assert(!text.includes('忘掉'));
  const roll = listRollouts(home)[0];
  assert(roll.consolidated); assert.equal(roll.summary, 'v0.1 项目记忆迁移归档');
  assert.match(path.basename(roll.file), new RegExp(`^\\d{8}-0000-migrated-${slug}\\.md$`));
  assert.deepEqual(roll.items.map(i => i.text), Array.from({ length: 12 }, (_, i) => `项目细节${i}`));
  assert.equal(text.split('\n').filter(l => l.includes('详见 rollouts/')).length, 12);
  assert.equal(text.split('\n').filter(l => l.includes('完成基础模块')).length, 1);
  for (const name of ['global.md', 'recent.md', `workspaces/${slug}.md`]) {
    const legacy = path.join(home, 'memory', 'legacy-v0.1', name);
    assert(fs.existsSync(legacy)); assert(!fs.existsSync(path.join(home, 'memory', name)));
  }
  assert.equal(fs.readFileSync(path.join(home, 'memory', 'legacy-v0.1', 'global.md'), 'utf8'), global);
  assert.equal(read(path.join(home, 'memory', 'legacy-v0.1', 'recent.md')), recent);
  assert.equal(read(path.join(home, 'memory', 'legacy-v0.1', 'workspaces', `${slug}.md`)), project);
  const beforeVersion = version(home);
  initializeMemory(home, cfg);
  assert.equal(read(path.join(home, 'memory', 'memory_summary.md')), text);
  assert.equal(listRollouts(home).length, 1); assert.equal(version(home), beforeVersion);
  assert(validateConsolidation({ summaryMarkdown: text }, { currentSummary: text, rollouts: [] }, home, cfg, ['忘掉']));
});

test('migration recovers originals already moved by an interrupted run', () => {
  const home = fs.mkdtempSync(path.join(runDir, 'migration-recovery-')), cfg = init(home);
  atomicWrite(path.join(home, 'memory', 'legacy-v0.1', 'global.md'), '# 全局记忆\n## 沟通习惯\n- 偏好逐步推导\n');
  atomicWrite(path.join(home, 'memory', 'workspaces', 'lab-1234.md'), '# 项目\n- 实验使用串行测试\n');
  initializeMemory(home, cfg);
  assert(read(path.join(home, 'memory', 'memory_summary.md')).includes('偏好逐步推导'));
  assert.equal(listRollouts(home)[0].items[0].text, '实验使用串行测试');
});

test('same workspace keeps readable topics and independent status routes; compose prioritizes current workspace', async () => {
  const { home } = setup({ backend: 'mock' });
  const ws = workspace(ROOT), day = new Date().toISOString().slice(0, 10);
  for (const [topic, summary, text, status] of [
    ['analog-opamp', '完成运放第六章推导', '运放练习已核对', 'completed'],
    ['memory-plugin', '记忆插件正在重构', '插件路由仍在实现', 'in_progress']
  ]) {
    hold(home);
    const file = transcript([{ type: 'USER_INPUT', content: `处理主题 ${topic}` }]);
    const mock = fixture(home, { extract: { skip: false, topic, summary, items: [{ text, category: 'task', scope: 'task', status, confidence: .9 }] },
      consolidate: { summaryMarkdown: emptySummary } });
    const message = { ...payload(file), conversationId: topic === 'analog-opamp' ? id : 'cdef5678-1111-2222-3333-444455556666' };
    await hook('stop', home, message); unlink(path.join(home, 'state', 'worker.lock'));
    await withMock(mock, () => runWorker({ home, force: true }));
  }
  const rolls = listRollouts(home);
  assert.equal(rolls.length, 2);
  for (const r of rolls) { assert(path.basename(r.file).endsWith(`-${r.topic}.md`)); r.consolidated = false; writeRollout(r); }
  writeJSON(path.join(home, 'config.json'), { ...init(home), backend: 'local' });
  await runWorker({ home, force: true });
  const text = read(path.join(home, 'memory', 'memory_summary.md'));
  assert.match(text, /\[已完成\] 完成运放第六章推导/);
  assert.match(text, /\[进行中\] 记忆插件正在重构/);
  for (const r of rolls) assert(text.includes(`rollouts/${path.basename(r.file)}`));
  assert.equal((sections(text)['用户画像与偏好'] || []).length, 0);
  const other = insertRecentRoute(text, { slug: 'other-project', date: day, summary: '另一个窗口完成校验' });
  const injection = compose({ summary: other, slug: ws.slug, archiveDir: path.join(home, 'rollouts') });
  assert(injection.indexOf('完成运放') < injection.indexOf('另一个窗口'));
  assert(injection.indexOf('记忆插件正在') < injection.indexOf('另一个窗口'));
  assert(injection.includes(path.join(home, 'rollouts').replaceAll('\\', '/')));
  assert(injection.includes('先核实实际源文件'));
  assert(injection.includes('才按需读取该文件'));
});

test('private and nomem tags remove inline, multiline, nested and unclosed text before pinning and outbound data', async () => {
  const { home } = setup(); hold(home);
  const secrets = ['局部机密暗号999', 'NOMEM_LOCAL_CANARY', 'ASSISTANT_PRIVATE_CANARY'];
  const input = `记住：以后回复先给结论<PrIvAtE>${secrets[0]}\n我有糖尿病</pRiVaTe>[NoMem]${secrets[1]}[/NOMEM]`;
  const file = transcript([{ type: 'USER_INPUT', content: input }, { type: 'PLANNER_RESPONSE', content: `完成说明<private>${secrets[2]}</private>` }]);
  const parsed = readTranscript(file), sent = outboundTranscript(parsed);
  assert.equal(parsed.latestUser, '记住：以后回复先给结论');
  for (const token of secrets) { assert(!sent.includes(token)); assert(!JSON.stringify(parsed).includes(token)); }
  assert.equal(redact('前<private>隐藏[nomem]嵌套[/nomem]</private>后'), '前后');
  assert.equal(redact('前[nomem]跨\n行[/nomem]后'), '前后');
  assert.equal(redact('前<PRIVATE>直到末尾'), '前');
  assert.equal(redact('前[nomem]直到末尾'), '前');
  assert.equal(safeText('正常<private>我有糖尿病</private>偏好'), '正常偏好');
  await queue(home, file, input); unlink(path.join(home, 'state', 'worker.lock'));
  await runWorker({ home, force: true });
  assert(read(path.join(home, 'memory', 'pinned.md')).includes('用户偏好：回复先给结论'));
  for (const source of walk(home)) for (const token of secrets) assert(!fs.readFileSync(source, 'utf8').includes(token), 'local privacy leak');
});

test('180-day retention protects references and missing archive suffixes normalize without rejection', async () => {
  const { home, cfg } = setup();
  for (const name of ['protected.md', 'expired.md', 'young.md']) seedRollout(home, { file: path.join(home, 'rollouts', name),
    consolidated: true, createdAt: Date.now() - (name === 'young.md' ? 179 : 181) * 86400_000 });
  let summary = insertRecentRoute(emptySummary, { slug: 'global', date: '2026-01-01', summary: '保留旧任务指针', rolloutRelPath: 'rollouts/protected.md' });
  atomicWrite(path.join(home, 'memory', 'memory_summary.md'), summary);
  await runWorker({ home, force: true });
  assert(fs.existsSync(path.join(home, 'rollouts', 'protected.md')));
  assert(!fs.existsSync(path.join(home, 'rollouts', 'expired.md')));
  assert(fs.existsSync(path.join(home, 'rollouts', 'young.md')));
  const output = { summaryMarkdown: summary.replace('rollouts/protected.md', 'rollouts/fake.md').replaceAll('\n', '  \r\n') };
  assert(validateConsolidation(output, { currentSummary: summary, rollouts: [] }, home, cfg, []));
  assert(!output.summaryMarkdown.includes('rollouts/fake.md'));
  assert(output.summaryMarkdown.includes('保留旧任务指针'));
  summary = summary.replace('## 待验证', '## 待验证\n- 不应恢复 | 详见 rollouts/expired.md');
  writeMemory(home, 'memory_summary.md', summary); commit(home, 'snapshot');
  const target = version(home);
  await cli(home, 'import', transcript([]));
  const result = await cli(home, 'rollback', String(target));
  assert.equal(result.code, 0);
  assert(!read(path.join(home, 'memory', 'memory_summary.md')).includes('rollouts/expired.md'));
});

test('consolidation validates hierarchy, slug provenance, status, safe single lines and exact headings', () => {
  const { home, cfg } = setup();
  const summary = insertRecentRoute(emptySummary, { slug: 'known-workspace', date: '2026-11-29', summary: '有效任务' });
  const input = { currentSummary: summary, rollouts: [{ slug: 'new-workspace' }] };
  assert(validateConsolidation({ summaryMarkdown: summary.replace('known-workspace', 'new-workspace') }, input, home, cfg));
  for (const text of [summary.replace('known-workspace', 'foreign-workspace'), summary.replace('#### 2026-11-29', '#### yesterday'),
    summary.replace('[已完成]', '[未开始]'), summary.replace('- [已完成]', '  - [已完成]'),
    summary.replace('## 用户画像与偏好', '## 用户画像与偏好\n### known-workspace'),
    summary + '正文散文\n', summary + '# 额外标题\n', summary.replace('## 通用经验与禁忌', '## 通用经验与禁忌\n- 项目位于 /srv/private'),
    summary.replace('## 待验证', '## 待验证\n- <private>隐藏</private>')]) {
    assert.equal(validateConsolidation({ summaryMarkdown: text }, input, home, cfg), false, text);
  }
  assert(validateConsolidation({ summaryMarkdown: summary.replace('有效任务', '保持“引号”和 /compact /api/v1，延长 rollouts/ 目录保留期，使用 Promise.race mobile email phone 邮箱 电话 voting') }, input, home, cfg));
  assert(validateConsolidation({ summaryMarkdown: summary.replace('[已完成]', '[completed]') }, input, home, cfg));
  const suffixed = { summaryMarkdown: summary.replace('### known-workspace', '### known-workspace-topic-a') };
  assert(validateConsolidation(suffixed, input, home, cfg));
  assert(suffixed.summaryMarkdown.includes('### known-workspace\n'));
  assert.equal(validateConsolidation({ summaryMarkdown: summary.replace('有效任务', '非法路径 rollouts/../secret.md') }, input, home, cfg), false);
});

test('compose trims complete lines and every empty nested heading at all budgets', () => {
  let summary = emptySummary;
  for (let i = 0; i < 7; i++) summary = insertRecentRoute(summary, { slug: i % 2 ? 'other' : 'here', date: `2026-11-${20 + i}`, summary: `任务条目${i}` });
  const full = compose({ summary, slug: 'here' });
  assert(full.includes('较早历史索引'));
  for (let budget = PREFIX.length; budget <= full.length; budget++) {
    const text = compose({ summary, slug: 'here', budget });
    if (!text) continue;
    assert(text.length <= budget); assert(text.split('\n').at(-1).startsWith('- '));
    const lines = text.split('\n').filter(l => /^##/.test(l) || l.startsWith('- '));
    for (let i = 0; i < lines.length; i++) if (lines[i].startsWith('#')) {
      const level = lines[i].match(/^#+/)[0].length;
      let bullet = false;
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].startsWith('- ')) { bullet = true; break; }
        if (lines[j].match(/^#+/)?.[0].length <= level) break;
      }
      assert(bullet, 'empty heading');
    }
  }
  const global = insertRecentRoute(emptySummary, { slug: '', date: '2026-11-29', summary: '全局近期任务' });
  assert(compose({ summary: global }).includes('## 当前工作区近期路由'));
});

test('processedSize skips unchanged transcripts and prunes inactive conversation entries', async () => {
  const { home } = setup(); hold(home);
  const file = transcript([{ type: 'USER_INPUT', content: '核对免重读逻辑' }]);
  await queue(home, file); unlink(path.join(home, 'state', 'worker.lock'));
  await runWorker({ home, force: true });
  const convsFile = path.join(home, 'state', 'convs.json'), convs = readJSON(convsFile);
  convs['deadbeef-1234'] = { ...convs[id], lastStopTs: Date.now() - 61 * 86400_000 };
  writeJSON(convsFile, convs);
  const original = fs.readFileSync;
  let count = 0;
  fs.readFileSync = function(source, ...args) { if (source === file) count++; return original.call(this, source, ...args); };
  try { await runWorker({ home, force: true }); } finally { fs.readFileSync = original; }
  assert.equal(count, 0); assert(!readJSON(convsFile)['deadbeef-1234']);
});

test('BOM compatibility, all forward compatible Codex flags and strict schema enums', () => {
  const { home, cfg } = setup();
  const file = path.join(home, 'state', 'bom.json');
  atomicWrite(file, '\uFEFF{"safe":true}'); assert.equal(read(file), '{"safe":true}'); assert.deepEqual(readJSON(file), { safe: true });
  assert.equal(readTranscript(transcript(['\uFEFF' + JSON.stringify({ type: 'USER_INPUT', content: 'BOM可见内容' })])).users[0], 'BOM可见内容');
  const args = codexArgs(home, cfg, 'extract');
  assert(!args.includes('--disable'));
  for (const feature of ['memories', 'plugins', 'apps', 'browser_use', 'computer_use', 'shell_tool', 'multi_agent', 'hooks', 'image_generation']) {
    const at = args.indexOf(`features.${feature}=false`); assert(at > 0); assert.equal(args[at - 1], '-c');
  }
  assert(args.includes('model_reasoning_effort="low"')); assert(args.includes('--sandbox')); assert(args.includes('read-only'));
  const schema = readJSON(path.join(ROOT, 'schemas', 'extract.schema.json'));
  const valid = { skip: false, topic: 'test-topic', summary: '', items: [{text:'普通任务', category:'task', scope:'task', status:'completed', confidence:.8}] };
  assert(matchesSchema(valid, schema));
  for (const [key, value] of [['category', 'project'], ['scope', 'workspace'], ['status', 'pending'], ['confidence', 1.1]]) {
    assert(!matchesSchema({ ...valid, items: [{ ...valid.items[0], [key]: value }] }, schema));
  }
});

test('installer copies all v0.2 files to isolated directories and manifest uses official fields', async () => {
  const { home } = setup(), target = path.join(runDir, 'installed-plugin');
  const result = await child('scripts/install.mjs', home, {}, { AGY_MEMORY_PLUGIN_DIR: target }, ['install']);
  assert.equal(result.code, 0, result.stderr);
  for (const dir of ['lib', 'hooks', 'worker', 'scripts', 'schemas', 'rules', 'skills']) {
    for (const source of walk(path.join(ROOT, dir))) assert.equal(read(path.join(target, path.relative(ROOT, source))), read(source));
  }
  assert.equal(readJSON(path.join(target, 'plugin.json')).version, '0.2.0');
  // https://antigravity.google/schemas/v1/plugin.json (checked 2026-11-29).
  const allowed = ['$schema','name','displayName','display_name','description','version','disabled','logo','suggestedPrompts','suggested_prompts','skills','author','homepage','repository','license','keywords','extensions','source','sourcePath','source_path'];
  assert(Object.keys(readJSON(path.join(target, 'plugin.json'))).every(key => allowed.includes(key)));
  atomicWrite(path.join(home, 'memory', 'pinned.md'), '# 明确偏好\n## 全局\n- 喜欢具体例子\n');
  const output = await child(path.relative(ROOT, path.join(target, 'hooks', 'session-start.mjs')), home, { workspacePaths: [ROOT] });
  assert.equal(output.code, 0);
  const text = JSON.parse(output.stdout).injectSteps[0].systemMessage.systemMessage;
  assert(text.includes(path.join(home, 'rollouts').replaceAll('\\', '/')));
  const stop = await child(path.relative(ROOT, path.join(target, 'hooks', 'stop.mjs')), home, {});
  assert.deepEqual(JSON.parse(stop.stdout), { decision: 'allow' });
  const hooks = readJSON(path.join(target, 'hooks.json'));
  assert.deepEqual(Object.keys(hooks), ['agy-memory']);
  assert.deepEqual(Object.keys(hooks['agy-memory']), ['SessionStart', 'Stop']);
});

test('local merge advances the same topic while preserving other tasks and legacy pending items', () => {
  const { home, cfg } = setup();
  const oldFile = 'rollouts/20261127-0000-abcd1234-memory-plugin.md';
  const newFile = 'rollouts/20261129-0000-abcd1234-memory-plugin.md';
  let summary = insertRecentRoute(emptySummary, { slug: 'here', date: '2026-11-27', status: '进行中', summary: '插件尚在实现', rolloutRelPath: oldFile });
  summary = insertRecentRoute(summary, { slug: 'here', date: '2026-11-28', status: '计划', summary: '运放练习待完成', rolloutRelPath: 'rollouts/20261128-0000-abcd1234-analog-opamp.md' });
  const input = { currentSummary: summary, pinned: '', forget: [], rollouts: [{ file: newFile, topic: 'memory-plugin', slug: 'here', date: '2026-11-29', summary: '插件已完成核验',
    items: [{ text: '实现已完成', scope: 'task', status: 'completed' }] }] };
  const result = localConsolidate(input, cfg).summaryMarkdown;
  assert(!result.includes('插件尚在实现')); assert(result.includes('[已完成] 插件已完成核验'));
  assert(result.includes('[计划] 运放练习待完成'));
  seedRollout(home, { items: [{ text: '旧工作区条目', scope: 'workspace', category: 'project', confidence: .8 }] });
  const legacy = listRollouts(home)[0].items[0];
  assert.equal(legacy.scope, 'task'); assert.equal(legacy.status, 'in_progress'); assert.equal(legacy.category, 'task');
});

test('v0.2 CLI aliases, scoped views, search, export and forget cover summary and archives', async () => {
  const { home } = setup();
  const slug = workspace(ROOT).slug;
  let summary = emptySummary;
  for (const [ws, date, text] of [[slug, '2026-11-20', '遗忘样本历史任务'], [slug, '2026-11-29', '遗忘样本当前任务'], ['other', '2026-11-29', '其他工作区内容']]) {
    summary = insertRecentRoute(summary, { slug: ws, date, summary: text }, Infinity, 1);
  }
  writeMemory(home, 'memory_summary.md', summary);
  seedRollout(home, { topic: 'cli-test', summary: '遗忘样本归档摘要', items: [{ text: '遗忘样本归档条目', scope: 'task', category: 'task', status: 'completed', confidence: .9 }] });
  const shown = (await cli(home, 'show')).stdout;
  assert.equal(shown, (await cli(home, 'show', 'global')).stdout);
  assert.equal(shown, (await cli(home, 'show', 'summary')).stdout);
  const recent = (await cli(home, 'show', 'recent')).stdout;
  assert(recent.includes('当前任务')); assert(!recent.includes('历史任务'));
  const scoped = (await cli(home, 'show', 'workspace', ROOT)).stdout;
  assert(scoped.includes('历史任务') && scoped.includes('当前任务')); assert(!scoped.includes('其他工作区内容'));
  const found = (await cli(home, 'search', '遗忘样本')).stdout;
  assert(found.includes('memory_summary.md') && found.includes('rollouts'));
  const dest = path.join(runDir, 'v02-export');
  assert.equal((await cli(home, 'export', dest)).code, 0);
  for (const roll of listRollouts(home)) assert.equal(read(path.join(dest, 'rollouts', path.basename(roll.file))), read(roll.file));
  assert(fs.existsSync(path.join(dest, 'forget.txt')));
  assert.equal((await cli(home, 'forget', '遗忘样本')).code, 0);
  assert(!read(path.join(home, 'memory', 'memory_summary.md')).includes('遗忘样本'));
  for (const roll of listRollouts(home)) { assert(!roll.summary.includes('遗忘样本')); assert(!roll.items.some(i => i.text.includes('遗忘样本'))); }
  assert(read(path.join(home, 'memory', 'forget.txt')).includes('遗忘样本'));
});

test('topic filenames sanitize sensitive and forgotten text and append step indices on collision', async () => {
  const { home } = setup({ backend: 'mock' });
  atomicWrite(path.join(home, 'memory', 'forget.txt'), 'blocked-topic\n');
  const file = transcript([{ type: 'USER_INPUT', content: '检查当前模块' }]);
  for (const topic of ['blocked-topic', 'salary-details', 'Useful Topic', 'Useful Topic']) {
    fs.appendFileSync(file, JSON.stringify({ type: 'USER_INPUT', content: '继续核验模块' }) + '\n');
    hold(home); await queue(home, file); unlink(path.join(home, 'state', 'worker.lock'));
    const mock = fixture(home, { extract: { skip: false, topic, summary: '完成模块核验', items: [] } });
    await withMock(mock, () => runWorker({ home, force: true }));
  }
  const names = listRollouts(home).map(r => path.basename(r.file));
  assert.equal(names.length, 4);
  assert.equal(names.filter(n => /-session(?:-\d+)?\.md$/.test(n)).length, 2);
  assert.equal(names.filter(n => /-useful-topic(?:-\d+)?\.md$/.test(n)).length, 2);
  assert(names.some(n => /-useful-topic-\d+\.md$/.test(n)));
  assert(!names.some(n => /blocked|salary/i.test(n)));
});
