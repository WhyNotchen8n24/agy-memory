import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import timers from 'node:timers/promises';
import { ROOT, init, memHome, workspace, encodePath, decodePath, excluded } from '../lib/paths.mjs';
import { read, readJSON, atomicWrite, writeJSON, mkdir, unlink, acquireLock, releaseLock, alive, log } from '../lib/io.mjs';
import { redact, minimize, isSensitive, safeText } from '../lib/redact.mjs';
import { readTranscript, outboundTranscript, unpackArgs } from '../lib/transcript.mjs';
import { compose, PREFIX } from '../lib/compose.mjs';
import { isExplicit, preference, localExtract, localConsolidate, appendUnverified } from '../lib/heuristics.mjs';
import { backend, codexArgs, codexExec, matchesSchema, agyArgs, findAgy, findCodex, backendState, deepseekExec } from '../lib/backend.mjs';
import * as vault from '../lib/vault.mjs';
import { initializeMemory, emptySummary, validateConsolidation, version, listRollouts, writeRollout, commit, writeMemory, gitAvailable } from '../lib/store.mjs';
import { sections, insertRecentRoute } from '../lib/summary.mjs';
import { runWorker } from '../worker/worker.mjs';
import { collectSessions, updateCatalog, streamLines, recall, chat } from '../lib/recall.mjs';
import { pathToFileURL } from 'node:url';

const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-memory-tests-'));
process.env.AGY_MEMORY_CRED_TARGET = 'agy-memory:__test_' + randomUUID() + '__';
process.env.AGY_MEMORY_BRAIN_DIRS = path.join(runDir, 'empty-brain');
mkdir(process.env.AGY_MEMORY_BRAIN_DIRS);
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
    const proc = spawn(process.execPath, [path.resolve(ROOT, script), ...args], { env: { ...baseEnv, AGY_MEMORY_HOME: home, ...env }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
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
  const { home } = setup({ idleMinutes: 999, turnsBeforeExtract: 6 }); hold(home);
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
test('missing codex skips, execution failures back off, and cooldown/daily limit bypass spawn', async () => {
  const { home, cfg } = setup({ backend: 'codex', codexPath: path.join(runDir, 'nonexistent-codex') });
  const value = readTranscript(transcript([{ type: 'USER_INPUT', content: '检查代码' }]));
  let result = await backend('extract', { slug: '', transcript: outboundTranscript(value), forget: [] }, home, cfg, value);
  assert.equal(result.backend, 'local');
  const file = path.join(home, 'state', 'backend.json');
  assert.equal(readJSON(file).providers.codex.failCount, 0);
  result = await backend('extract', { forget: [] }, home, { ...cfg, codexPath: process.execPath }, value);
  const state = readJSON(file);
  assert(state.providers.codex.nextRetryAt > Date.now()); assert.equal(state.count, 0);
  result = await backend('extract', { forget: [] }, home, { ...cfg, codexPath: process.execPath }, value);
  assert.equal(result.backend, 'local'); assert.deepEqual(readJSON(file), state);
  writeJSON(file, { day: new Date().toISOString().slice(0, 10), calls: 30, backoffUntil: 0 });
  result = await backend('extract', { forget: [] }, home, { ...cfg, codexPath: process.execPath }, value);
  assert.equal(result.backend, 'local'); assert.equal(readJSON(file).providers.codex.count, 30);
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
  assert.equal(readJSON(path.join(target, 'plugin.json')).version, '0.4.1');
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

let historyId = 0;
function historySession(brain, rows, { id: convId = (++historyId).toString(16).padStart(8, '0') + '-1234-abcd-1234-123456789abc', full, ws = '', ts = Date.now() } = {}) {
  const dir = path.join(brain, convId, '.system_generated', 'logs'), file = path.join(dir, 'transcript.jsonl');
  const header = ws ? [{ type: 'SYSTEM_MESSAGE', content: `Command Working Directory: ${ws}` }] : [];
  atomicWrite(file, [...header, ...rows].map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\n') + '\n');
  if (full) atomicWrite(path.join(dir, 'transcript_full.jsonl'), [...header, ...full].map(r => JSON.stringify(r)).join('\n') + '\n');
  for (const f of [file, ...(full ? [path.join(dir, 'transcript_full.jsonl')] : [])]) fs.utimesSync(f, ts / 1000, ts / 1000);
  return { id: convId, file, fullFile: path.join(dir, 'transcript_full.jsonl') };
}
function recallSetup(extra = {}) {
  const data = setup(extra), brain = fs.mkdtempSync(path.join(runDir, 'brain-'));
  return { ...data, brain, env: { ...baseEnv, AGY_MEMORY_BRAIN_DIRS: brain } };
}
const userRow = content => ({ type: 'USER_INPUT', content });
const aiRow = (content, tool_calls = []) => ({ type: 'PLANNER_RESPONSE', content, tool_calls });
const recallCLI = (home, env, ...args) => child('scripts/memctl.mjs', home, {}, env, args);

test('v0.3 full transcript discovery extracts visible code, all editing tools and commands without noise', async () => {
  const { home, cfg, brain, env } = recallSetup();
  const rows = [userRow('<USER_REQUEST>查找 ArchiveNeedle 实现</USER_REQUEST><SYSTEM_REMINDER>WRAPPER_NOISE</SYSTEM_REMINDER>'),
    { type: 'GENERIC', content: 'GENERIC_NOISE' }, { type: 'SYSTEM_MESSAGE', content: 'SYSTEM_NOISE' },
    aiRow('<thinking>THINKING_NOISE</thinking>ArchiveNeedle 正文\n```js\nfunction visibleCode() {}\n```', [
      { name: 'write_file', args: JSON.stringify(JSON.stringify({ Path: String.raw`D:\repo\full.mjs`, Content: 'function ArchiveNeedleFull() {\n  return 42;\n}' })) },
      { name: 'edit_file', args: { path: 'D:/repo/edit.mjs', target: 'ArchiveNeedle old', replacement: 'ArchiveNeedle replacement' } },
      { name: 'mcp_agy-dart_fast_apply_edits', args: { edits: [{path:'D:/repo/new.mjs', create:'ArchiveNeedle create'}, {path:'D:/repo/patch.mjs', hunks:[{replacement:'ArchiveNeedle hunk'}]}] } },
      { function: { name: 'run_command', arguments: JSON.stringify({ CommandLine: JSON.stringify('node ArchiveNeedle-check.mjs') }) } },
      { name: 'mcp_agy-dart_run_checks', args: { commands: [{ command: 'node ArchiveNeedle-extra.mjs' }] } },
      { name: 'read_file', args: { path: 'READ_NOISE', content: 'READ_NOISE' } }
    ]), aiRow('[agy-memory] INJECT_NOISE')];
  const session = historySession(brain, [aiRow('TRUNCATED_ONLY', [{name:'write_file',args:{content:'cut'}}])], { full: rows, ws: ROOT });
  const collected = collectSessions(home, cfg, env);
  assert.equal(decodePath(collected[0].transcriptPath), session.fullFile);
  const result = await recallCLI(home, env, 'recall', '--code', 'ArchiveNeedle');
  assert.equal(result.code, 0, result.stderr); assert(result.stdout.includes('ArchiveNeedleFull'));
  const output = chat(home, cfg, [session.id.slice(0, 8)], env);
  for (const token of ['visibleCode','ArchiveNeedleFull','ArchiveNeedle old','ArchiveNeedle replacement','ArchiveNeedle create','ArchiveNeedle hunk','ArchiveNeedle-check','ArchiveNeedle-extra','写入文件','修改文件','创建文件','执行命令']) assert(output.includes(token), token);
  for (const token of ['WRAPPER_NOISE','GENERIC_NOISE','SYSTEM_NOISE','THINKING_NOISE','READ_NOISE','INJECT_NOISE','TRUNCATED_ONLY']) assert(!output.includes(token), token);
  assert(output.includes('  return 42;'));
  const onlyUser = historySession(brain, [userRow('ONLY_USER_SEARCH')]);
  assert.equal(recall(home, cfg, ['ONLY_USER_SEARCH', '--code'], env), '未在本地历史对话中找到匹配内容。');
  assert(onlyUser.id);
});

test('v0.3 cross-turn tokens, full versus partial matches, workspace scoring and current-session exclusion', async () => {
  const { home, cfg, brain, env } = recallSetup();
  const other = historySession(brain, [userRow('alpha'), aiRow('beta answer')], { ws: 'D:/OtherWorkspace', ts: Date.now() + 1000 });
  const current = historySession(brain, [userRow('alpha'), aiRow('beta answer')], { ws: ROOT, ts: Date.now() });
  historySession(brain, [userRow('alpha partial')], { ws: ROOT, ts: Date.now() + 2000 });
  const text = recall(home, cfg, ['alpha', '--workspace', ROOT, 'beta', '--limit', '2'], env);
  assert(text.indexOf(current.id.slice(0,8)) < text.indexOf(other.id.slice(0,8)));
  assert(!text.includes('partial')); assert(!text.includes('部分关键词'));
  assert(recall(home, cfg, ['alpha', 'missing-token'], env).includes('部分关键词命中'));
  assert(!recall(home, cfg, ['alpha','beta','--exclude', current.id], env).includes(current.id.slice(0,8)));
  assert(!recall(home, cfg, ['alpha','beta'], { ...env, ANTIGRAVITY_CONVERSATION_ID: other.id }).includes(other.id.slice(0,8)));
});

test('v0.3 chat short-prefix chooses newest, ranges by raw step, exports full clean Markdown and supports busy worker', async () => {
  const { home, cfg, brain, env } = recallSetup();
  historySession(brain, [userRow('older prefix')], { id:'aabbccdd-1111-1111-1111-111111111111', ts: Date.now()-1000 });
  const session = historySession(brain, [userRow('first step'), {type:'GENERIC',content:'noise'}, aiRow('third step', [{name:'write_file',args:{Path:'D:/repo/code.mjs',Content:'function rangeCode() {\n  return true;\n}'}}])],
    { id:'aabbccdd-2222-2222-2222-222222222222' });
  hold(home);
  const result = await recallCLI(home, env, 'chat', 'AABBCCDD', '--range', '2');
  assert.equal(result.code, 0, result.stderr); assert(result.stdout.includes(session.id)); assert(result.stdout.includes('rangeCode'));
  assert(!result.stdout.includes('first step')); assert(!result.stdout.includes('older prefix'));
  assert.equal((await recallCLI(home, env, 'recall', 'rangeCode')).code, 0);
  const out = path.join(runDir, 'exports', 'history.md');
  assert.equal((await recallCLI(home, env, 'chat', session.id, '--out', out)).code, 0);
  assert(read(out).includes('first step') && read(out).includes('rangeCode'));
  assert(read(out).includes('```\nfunction rangeCode()'));
  for (const args of [[session.id,'--range','4-2'],[session.id,'--range','bad'],[session.id,'--range','2x'],[session.id,'--unknown']]) assert.throws(() => chat(home, cfg, args, env), /[\u4e00-\u9fff]/);
  assert.throws(() => recall(home, cfg, ['--limit','11','x'], env), /条数/);
  assert.throws(() => recall(home, cfg, [], env), /请提供要回溯的关键词/);
  assert.throws(() => chat(home, cfg, ['ffffffff'], env), /未找到对应的历史会话/);
  assert.throws(() => chat(home, cfg, [session.id, '--out', path.join(home,'bad.md')], env), /记忆数据目录之外/);
});

test('v0.3 later nomem invalidates all earlier matches and ranges, persists a permanent incognito bit, and reads cached private files zero times', () => {
  const { home, cfg, brain, env } = recallSetup();
  const session = historySession(brain, [aiRow('```\nfunction hiddenEarlierCode() {}\n```'), userRow('最后决定 #nomem')]);
  assert.equal(recall(home, cfg, ['hiddenEarlierCode'], env), '未在本地历史对话中找到匹配内容。');
  assert.equal(readJSON(path.join(home,'state','catalog.json'))[session.id].incognito, true);
  updateCatalog(home, { [session.id]: { transcriptPath:encodePath(session.file), slug:'', ts:Date.now()+100, size:1, incognito:false } });
  assert.equal(readJSON(path.join(home,'state','catalog.json'))[session.id].incognito, true);
  const original = fs.readSync;
  let reads = 0;
  fs.readSync = function(...args) { reads++; return original.apply(this,args); };
  try { assert.throws(() => chat(home, cfg, [session.id,'--range','0'], env), /无痕/); } finally { fs.readSync = original; }
  assert.equal(reads, 0);
  const fresh = historySession(brain, [userRow('RangeHiddenCode'), userRow('后置 #nomem')]);
  const out = path.join(runDir,'private-export.md');
  assert.throws(() => chat(home, cfg, [fresh.id,'--range','0','--out',out], env), /无痕/); assert(!fs.existsSync(out));
});

test('v0.3 recall/chat remove private and forgotten blocks, redact secrets, preserve indentation and working-drive paths, and persist metadata only', async () => {
  const { home, cfg, brain, env } = recallSetup();
  const key = 'sk-'+'A'.repeat(24), phone = '13800138000', secret = 'unique-pass-999';
  const raw = `function PublicNeedle() {\n  const key = "${key}";\n  const password = "${secret}";\n  const phone = "${phone}";\n  const home = "C:/Users/HiddenUser/project";\n  const work = "D:/repo/src/index.js";\n  <private>私密实现999</private>[nomem]内部口令888[/nomem]\n}`;
  const session = historySession(brain, [userRow('这是一条独特原话不得存入数据目录'), aiRow('', [{name:'write_file',args:{Path:'D:/repo/public.mjs',Content:raw}}]),
    aiRow('含糖尿病的 SensitiveNeedle 不应回溯'), aiRow('将被遗忘的 ForgetNeedle 内容')], { ws:'C:/Users/HiddenUser/ProjectSafe' });
  let output = chat(home, cfg, [session.id], env);
  for (const token of ['PublicNeedle','[REDACTED:KEY]','[REDACTED:PHONE]','[REDACTED:SECRET]','<HOME>','D:/repo/src/index.js','  const work']) assert(output.includes(token), token);
  for (const token of [key,phone,secret,'HiddenUser','私密实现999','内部口令888','SensitiveNeedle']) assert(!output.includes(token), token);
  for (const token of ['私密实现999','内部口令888','SensitiveNeedle']) assert.equal(recall(home,cfg,[token],env), '未在本地历史对话中找到匹配内容。');
  assert(recall(home,cfg,['PublicNeedle','--code'],env).includes('PublicNeedle'));
  assert.equal((await cli(home,'forget','ForgetNeedle')).code, 0);
  assert.equal(recall(home,cfg,['ForgetNeedle'],env), '该关键词已被标记为遗忘，不返回历史记录。');
  output = chat(home,cfg,[session.id],env); assert(!output.includes('ForgetNeedle'));
  const out = path.join(runDir,'clean-export.md'); chat(home,cfg,[session.id,'--out',out],env);
  assert(!read(out).includes('私密实现999')); assert(!read(out).includes('ForgetNeedle'));
  for (const file of walk(home)) {
    const content = fs.readFileSync(file,'utf8');
    for (const token of [raw,key,phone,secret,'HiddenUser','这是一条独特原话不得存入数据目录',session.file,brain,ROOT,os.homedir()]) assert(!content.includes(token), 'metadata privacy leak');
  }
});

test('v0.3 multi-client discovery sniffs and caches legacy workspaces, applies exclusions, and supplements slugs from rollouts', () => {
  const {home,cfg,brain,env} = recallSetup({ excludeWorkspaces:['D:/ExcludedWorkspace'] });
  const second = fs.mkdtempSync(path.join(runDir,'cli-brain-'));
  env.AGY_MEMORY_BRAIN_DIRS = [brain,second].join(path.delimiter);
  const first = historySession(brain,[userRow('LegacyNeedle first')],{ws:ROOT});
  const other = historySession(second,[userRow('LegacyNeedle second')],{ws:'D:/AnotherWorkspace'});
  const hidden = historySession(second,[userRow('LegacyNeedle excluded')],{ws:'D:/ExcludedWorkspace/sub'});
  let sessions = collectSessions(home,cfg,env);
  assert.equal(sessions.length,2); assert(sessions.every(s=>s.slug));
  assert.equal(sessions.find(s=>s.id===first.id).slug,workspace(ROOT).slug);
  assert(!readJSON(path.join(home,'state','catalog.json'))[hidden.id]);
  const original = fs.readSync; let headReads=0;
  fs.readSync = function(fd,buffer,...args) { if(buffer.length===16384) headReads++; return original.call(this,fd,buffer,...args); };
  try { collectSessions(home,cfg,{...env,AGY_MEMORY_BRAIN_DIRS:brain}); } finally { fs.readSync=original; }
  assert.equal(headReads,0);
  const bare = historySession(brain,[userRow('BareNeedle')]);
  seedRollout(home,{conversationId:bare.id,slug:workspace(ROOT).slug,consolidated:true});
  sessions=collectSessions(home,cfg,env); assert.equal(sessions.find(s=>s.id===bare.id).slug,workspace(ROOT).slug);
  assert(recall(home,cfg,['LegacyNeedle'],env).includes(other.id.slice(0,8)));
  assert.equal(collectSessions(setup().home,cfg,{...env,AGY_MEMORY_BRAIN_DIRS:''}).length,0);
});

test('v0.3 worker catalogs consumed events, later privacy markers, and workspace ownership before 60-day pruning', async () => {
  const {home,cfg} = setup(); hold(home);
  const file = transcript([userRow('OldOwnershipNeedle')]);
  await queue(home,file); unlink(path.join(home,'state','worker.lock'));
  await runWorker({home,force:true});
  assert(readJSON(path.join(home,'state','catalog.json'))[id]);
  const convs=readJSON(path.join(home,'state','convs.json'));
  convs[id].lastStopTs=Date.now()-61*86400_000; writeJSON(path.join(home,'state','convs.json'),convs);
  await runWorker({home,force:true});
  assert(!readJSON(path.join(home,'state','convs.json'))[id]);
  const catalog=readJSON(path.join(home,'state','catalog.json'));
  assert.equal(catalog[id].slug,workspace(ROOT).slug); assert.equal(decodePath(catalog[id].transcriptPath),file);
  assert(recall(home,cfg,['OldOwnershipNeedle'],baseEnv).includes(id.slice(0,8)));
  fs.appendFileSync(file,JSON.stringify(userRow('后补 #nomem'))+'\n');
  hold(home); await queue(home,file); unlink(path.join(home,'state','worker.lock'));
  await runWorker({home,force:true});
  assert.equal(readJSON(path.join(home,'state','catalog.json'))[id].incognito,true);
});

test('v0.3 UTF-8 boundary decoding, giant noise rejection, raw line numbers and 60KB code limits', () => {
  const {home,cfg,brain,env}=recallSetup();
  const prefix='{"type":"USER_INPUT","content":"';
  const crossing=prefix+'x'.repeat(65535-Buffer.byteLength(prefix))+'中文边界命中"}';
  const session=historySession(brain,[crossing,{type:'GENERIC',content:'z'.repeat(2_500_000)},aiRow('',[{name:'write_file',args:{Path:'D:/repo/huge.mjs',Content:'LongCodeNeedle\n'+'x'.repeat(65_000)+'TAIL_MUST_TRUNCATE'}}])]);
  const lines=[]; streamLines(session.file,(line,index)=>lines.push({line,index}));
  assert.deepEqual(lines.map(l=>l.index),[0,2]); assert(lines[0].line.includes('中文边界命中')); assert(!lines[0].line.includes('\uFFFD'));
  assert(recall(home,cfg,['中文边界命中'],env).includes('中文边界命中'));
  const output=chat(home,cfg,[session.id,'--range','2'],env); assert(output.length<=10000); assert(output.includes('内容较长已截断'));
  const out=path.join(runDir,'huge-export.md'); chat(home,cfg,[session.id,'--out',out],env);
  assert(read(out).includes('单文件过长已截断')); assert(!read(out).includes('TAIL_MUST_TRUNCATE'));
  const bom=path.join(runDir,'stream-bom.jsonl'); atomicWrite(bom,'\uFEFFfirst\r\nsecond');
  const seen=[];streamLines(bom,(line,i)=>seen.push([line,i]));assert.deepEqual(seen,[['first',0],['second',1]]);
});

test('v0.3 scanner skips a 64MB irrelevant line within a 32MB heap', async () => {
  const file=path.join(runDir,'giant-noise.jsonl'); atomicWrite(file,'{"type":"GENERIC","content":"');
  const chunk='x'.repeat(1024*1024);
  for(let i=0;i<64;i++) fs.appendFileSync(file,chunk);
  fs.appendFileSync(file,'"}\n'+JSON.stringify(userRow('after giant line'))+'\n');
  const script=path.join(runDir,'small-heap.mjs');
  atomicWrite(script,`const {streamLines}=await import(${JSON.stringify(pathToFileURL(path.join(ROOT,'lib','recall.mjs')).href)});let count=0;streamLines(process.argv[2],(line,i)=>{if(i!==1)throw Error('wrong step');count++;});console.log(count);`);
  const result=spawnSync(process.execPath,['--max-old-space-size=32',script,file],{env:baseEnv,encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'1');
});

test('v0.3 catalog prunes missing paths, whitelists fields, caps newest 5000 records and removes stale keys', () => {
  const {home}=setup(), file=transcript([userRow('metadata test')]), entries={};
  for(let i=0;i<5002;i++) entries[i.toString(16).padStart(8,'0')]={transcriptPath:encodePath(file),slug:'known-12345678',ts:i,size:10,incognito:false,title:'NEVER_PERSIST_TITLE',path:file};
  entries.deadbeef={transcriptPath:encodePath(path.join(runDir,'missing-log.jsonl')),slug:'',ts:99999,size:-1,incognito:false};
  const catalog=updateCatalog(home,entries);
  assert(Object.keys(catalog).length>0&&Object.keys(catalog).length<=5000);assert(!catalog['00000000']);assert(catalog['00001389']);assert(!catalog.deadbeef);
  assert(fs.statSync(path.join(home,'state','catalog.json')).size<600_000);
  for(const row of Object.values(catalog))assert.deepEqual(Object.keys(row).sort(),['transcriptPath','slug','ts','size','incognito'].sort());
  const text=read(path.join(home,'state','catalog.json'));assert(!text.includes('NEVER_PERSIST_TITLE'));assert(!text.includes(file));
  const {home:other,cfg}=setup();
  atomicWrite(path.join(other,'state','catalog.json'),JSON.stringify({deadbeef:entries.deadbeef}));
  collectSessions(other,cfg,baseEnv);assert(!readJSON(path.join(other,'state','catalog.json')).deadbeef);
  const brain=fs.mkdtempSync(path.join(runDir,'replacement-brain-'));
  const found=historySession(brain,[userRow('RecoveredCatalogNeedle')]);
  atomicWrite(path.join(other,'state','catalog.json'),JSON.stringify({[found.id]:entries.deadbeef}));
  assert(recall(other,cfg,['RecoveredCatalogNeedle'],{...baseEnv,AGY_MEMORY_BRAIN_DIRS:brain}).includes(found.id.slice(0,8)));
});

test('v0.3 recalls scan at least 300 sessions, stop only after enough complete hits, and --all reaches old exact phrases', () => {
  const {home,cfg,brain,env}=recallSetup(), now=Date.now();
  for(let i=0;i<300;i++)historySession(brain,[userRow('alpha'),aiRow('beta')],{ts:now-i*1000});
  const old=historySession(brain,[userRow('alpha beta coldunique')],{ts:now-301000});
  let opened=0;const original=fs.openSync;
  fs.openSync=function(file,...args){if(path.basename(String(file))==='transcript.jsonl')opened++;return original.call(this,file,...args);};
  let normal,full;
  try {
    normal=recall(home,cfg,['alpha','beta','--limit','1'],env);
    opened=0;full=recall(home,cfg,['--all','alpha','beta','--limit','1'],env);
    assert.equal(opened,301);
    opened=0;assert(recall(home,cfg,['coldunique','--limit','1'],env).includes(old.id.slice(0,8)));assert.equal(opened,301);
    opened=0;recall(home,cfg,['alpha','beta','--limit','1'],env);assert.equal(opened,300);
  }finally{fs.openSync=original;}
  assert(!normal.includes(old.id.slice(0,8)));assert(full.includes(old.id.slice(0,8)));
});

test('v0.3 coarse filtering avoids parsing noise and irrelevant rows, while late privacy checks always parse', () => {
  const {home,cfg,brain,env}=recallSetup();
  const session=historySession(brain,[{type:'GENERIC',content:'COARSE_NOISE'},{type:'SYSTEM_MESSAGE',content:'COARSE_SYSTEM'},userRow('COARSE_UNRELATED'),userRow('COARSE_MATCH'),userRow('COARSE_LATE #nomem')]);
  collectSessions(home,cfg,env);
  const original=JSON.parse,parsed=[];
  JSON.parse=function(text,...args){if(typeof text==='string'&&/^\{"type":/.test(text))parsed.push(text);return original.call(this,text,...args);};
  try{assert.equal(recall(home,cfg,['COARSE_MATCH'],env),'未在本地历史对话中找到匹配内容。');}finally{JSON.parse=original;}
  assert.equal(parsed.length,2);assert(parsed.some(s=>s.includes('COARSE_LATE')));assert(!parsed.some(s=>s.includes('COARSE_UNRELATED')));
  assert(readJSON(path.join(home,'state','catalog.json'))[session.id].incognito);
});

test('v0.3 data-dir migration copies data and git history losslessly, preserves source and pointer on ordinary upgrades, and routes installed hooks/CLI', async () => {
  const {home}=setup(), target=path.join(runDir,'data-plugin'), next=path.join(runDir,'new-data');
  atomicWrite(path.join(home,'memory','pinned.md'),'# 明确偏好\n## 全局\n- 喜欢先给结论\n');
  seedRollout(home,{consolidated:true});commit(home,'data-copy-fixture');
  atomicWrite(path.join(home,'trash','preserved.txt'),'OLD_TRASH');
  const snapshot=new Map(walk(home).map(file=>[path.relative(home,file),fs.readFileSync(file)]));
  const install=await child('scripts/install.mjs',home,{}, {AGY_MEMORY_PLUGIN_DIR:target},['install','--data-dir',next]);
  assert.equal(install.code,0,install.stderr);assert(install.stdout.includes('旧目录全部保留'));
  assert.equal(read(path.join(target,'.data-dir')).trim(),next);
  for(const [rel,bytes]of snapshot){assert.deepEqual(fs.readFileSync(path.join(home,rel)),bytes);if(!rel.startsWith(`trash${path.sep}`))assert.deepEqual(fs.readFileSync(path.join(next,rel)),bytes);}
  assert(!fs.existsSync(path.join(next,'trash','preserved.txt')));
  const env={AGY_MEMORY_HOME:'',AGY_MEMORY_PLUGIN_DIR:target};
  assert.equal(memHome({...env}),next);
  assert.equal(memHome({...env,AGY_MEMORY_HOME:home}),home);
  assert.equal(memHome({PLUGIN_DATA:ROOT}),path.join(os.homedir(),'.gemini','agy-memory-data'));
  const script=rel=>path.relative(ROOT,path.join(target,rel));
  const start=await child(script('hooks/session-start.mjs'),home,{workspacePaths:[ROOT]},env);
  assert.equal(start.code,0,start.stderr);assert(JSON.parse(start.stdout).injectSteps[0].systemMessage.systemMessage.includes(next.replaceAll('\\','/')));
  hold(next);
  const file=transcript([userRow('pointer hook event')]);
  const stop=await child(script('hooks/stop.mjs'),home,payload(file),env);assert.deepEqual(JSON.parse(stop.stdout),{decision:'allow'});
  assert(read(path.join(next,'state','queue.jsonl')).includes(id));assert(!fs.existsSync(path.join(home,'state','queue.jsonl')));
  const status=await child(script('scripts/memctl.mjs'),home,{},env,['status']);assert.equal(JSON.parse(status.stdout).home,next);
  const upgrade=await child('scripts/install.mjs',home,{},env,['install']);assert.equal(upgrade.code,0,upgrade.stderr);
  assert.equal(read(path.join(target,'.data-dir')).trim(),next);
  assert.equal(memHome({AGY_MEMORY_PLUGIN_DIR:target}),next);
  assert(!fs.existsSync(path.join(ROOT,'.data-dir')));
});

test('v0.3 output caps, path pointer parsing and Node 20 builtins remain bounded', () => {
  const {home,cfg,brain,env}=recallSetup();
  for(let i=0;i<10;i++)historySession(brain,[aiRow('BudgetNeedle\n'+'detail '.repeat(3000))]);
  const output=recall(home,cfg,['BudgetNeedle','--limit','10'],env);assert(output.length+1<=6500);assert(output.includes('查看完整上下文'));
  const one=collectSessions(home,cfg,env)[0];assert(chat(home,cfg,[one.id],env).length+1<=10000);
  for(const dir of ['lib','hooks','worker','scripts'])for(const file of walk(path.join(ROOT,dir)).filter(f=>f.endsWith('.mjs')))assert(!read(file).includes('node:sqlite'));
  const plugin=fs.mkdtempSync(path.join(runDir,'pointer-'));
  atomicWrite(path.join(plugin,'.data-dir'),'\uFEFF  '+home+'\n');assert.equal(memHome({AGY_MEMORY_PLUGIN_DIR:plugin}),home);
  atomicWrite(path.join(plugin,'.data-dir'),'  \n');assert.equal(memHome({AGY_MEMORY_PLUGIN_DIR:plugin}),path.join(os.homedir(),'.gemini','agy-memory-data'));
});

test('v0.3 production brain enumeration covers desktop, CLI and IDE under an isolated home', () => {
  const {home,cfg}=setup(), fakeHome=fs.mkdtempSync(path.join(runDir,'fake-os-home-'));
  for(const name of ['antigravity','antigravity-cli','antigravity-ide','unrelated'])historySession(path.join(fakeHome,'.gemini',name,'brain'),[userRow('AutoDiscoveryNeedle')]);
  const original=os.homedir;os.homedir=()=>fakeHome;
  try{const sessions=collectSessions(home,cfg,{});assert.equal(sessions.length,3);assert(recall(home,cfg,['AutoDiscoveryNeedle'],{}).includes('历史回溯'));}finally{os.homedir=original;}
});

test('v0.3 worker honors the permanent catalog privacy flag even when a truncated source lacks the marker', async () => {
  const {home}=setup();const file=transcript([userRow('记住：以后回答简洁')]);
  updateCatalog(home,{[id]:{transcriptPath:encodePath(file),slug:'',ts:Date.now(),size:fs.statSync(file).size,incognito:true}});
  hold(home);await queue(home,file,'记住：以后回答简洁');unlink(path.join(home,'state','worker.lock'));
  await runWorker({home,force:true});
  assert.equal(listRollouts(home).length,0);assert(!read(path.join(home,'memory','pinned.md')).includes('- '));
  assert(readJSON(path.join(home,'state','convs.json'))[id].incognito);
});

test('v0.3 audit regressions: inline [agy-memory] code survives, self-queries skip, steady reads do zero writes, slug headers show, and races fail safe', async () => {
  const {home,cfg,brain,env}=recallSetup();
  const wsSlug=workspace(ROOT).slug;
  const session=historySession(brain,[
    userRow('请优化 [agy-memory] 注入头前缀逻辑'),
    aiRow('已更新 [agy-memory] 注入组装代码',[
      {name:'write_file',args:{Path:'D:/repo/compose.mjs',Content:'export const PREFIX = "[agy-memory] InlineCodeSurvives";'}},
      {name:'run_command',args:{CommandLine:'node "C:/plugin/scripts/memctl.mjs" recall SelfQueryNoise'}},
      {name:'run_command',args:{CommandLine:'node scripts/bench-hooks.mjs RealBenchCmd'}}
    ]),
    aiRow('[agy-memory] PureInjectedBlockNoise')
  ],{ws:ROOT});
  const hit=recall(home,cfg,['InlineCodeSurvives','--code'],env);
  assert(hit.includes('InlineCodeSurvives'));assert(hit.includes(wsSlug));
  assert.equal(recall(home,cfg,['SelfQueryNoise'],env),'未在本地历史对话中找到匹配内容。');
  assert.equal(recall(home,cfg,['PureInjectedBlockNoise'],env),'未在本地历史对话中找到匹配内容。');
  const fullChat=chat(home,cfg,[session.id.slice(0,8)],env);
  assert(fullChat.includes(wsSlug));assert(fullChat.includes('已更新 [agy-memory] 注入组装代码'));
  assert(fullChat.includes('RealBenchCmd'));assert(!fullChat.includes('SelfQueryNoise'));assert(!fullChat.includes('PureInjectedBlockNoise'));

  let writes=0;const origWrite=fs.writeFileSync;
  fs.writeFileSync=function(...args){writes++;return origWrite.apply(this,args);};
  try{recall(home,cfg,['InlineCodeSurvives'],env);chat(home,cfg,[session.id.slice(0,8)],env);}finally{fs.writeFileSync=origWrite;}
  assert.equal(writes,0,'steady-state recall/chat must not rewrite catalog or lock files');

  assert.equal(streamLines(path.join(runDir,'vanished-mid-scan.jsonl'),()=>{}),false);
  if(process.platform==='win32'){
    const target=path.join(runDir,'case-plugin'),dataDir=path.join(runDir,'CaseData');
    mkdir(path.join(dataDir,'memory'));atomicWrite(path.join(dataDir,'memory','pinned.md'),'# 明确偏好\n## 全局\n- 保持幂等\n');
    atomicWrite(path.join(target,'.data-dir'),dataDir.toUpperCase()+'\n');
    const same=await child('scripts/install.mjs',dataDir,{},{AGY_MEMORY_HOME:'',AGY_MEMORY_PLUGIN_DIR:target},['install','--data-dir',dataDir.toLowerCase()]);
    assert.equal(same.code,0,same.stderr);
  }
});

test('v0.3 third-party audit: backslash/quote queries, dev health/diagnostics terms, per-line privacy, exit_plan_mode, CJK unspaced fallback, search hint and zero plugin-dir cache', async () => {
  for(const devPhrase of ['环境健康检查 /healthz 接口正常','运行 diagnostics 故障诊断日志','采用外科手术式修改与手术式补丁','check service health and compiler diagnostics']){
    assert.equal(isSensitive(devPhrase),false,`dev phrase falsely flagged: ${devPhrase}`);
  }
  for(const realSensitive of ['个人健康有问题需要住院做手术','临床诊断出抑郁','mental health therapy','diagnosed with diabetes']){
    assert.equal(isSensitive(realSensitive),true,`real sensitive missed: ${realSensitive}`);
  }

  const {home,cfg,brain,env}=recallSetup();
  const session=historySession(brain,[
    userRow('请讨论模电第六章'),
    aiRow('理想运放的共模增益为零，下面给出方案',[
      {name:'exit_plan_mode',args:{plan:'## 架构规划\n采用双缓冲流式方案 PlanBlueprintNeedle'}},
      {name:'write_file',args:{Path:String.raw`D:\repo\server\health.mjs`,Content:[
        '// 环境健康检查与 diagnostics',
        String.raw`const dir = "D:\repo\server";`,
        String.raw`const bom = /^\uFEFF/;`,
        '// 我有糖尿病单行注释不应连坐整份文件',
        'export function keepHealthyServer() { return dir; }'
      ].join('\n')}}
    ])
  ],{ws:ROOT});

  assert(recall(home,cfg,[String.raw`D:\repo\server`],env).includes('keepHealthyServer'));
  assert(recall(home,cfg,[String.raw`\uFEFF`],env).includes('keepHealthyServer'));
  assert(recall(home,cfg,['"d:\\repo\\server"'],env).includes('keepHealthyServer'));
  assert(recall(home,cfg,['PlanBlueprintNeedle'],env).includes('提交方案计划'));
  assert(recall(home,cfg,['模电共模增益推导'],env).includes('长词自动拆解命中'));

  const chatOut=chat(home,cfg,[session.id.slice(0,8)],env);
  assert(chatOut.includes('keepHealthyServer'));
  assert(chatOut.includes('环境健康检查与 diagnostics'));
  assert(!chatOut.includes('糖尿病'));

  const missSearch=await cli(home,'search','NonExistentSummaryToken');
  assert.equal(missSearch.code,0);assert(missSearch.stdout.includes('recall'));

  const isolatedPlugin=path.join(runDir,'no-c-cache-plugin');
  await child('scripts/install.mjs',home,{},{AGY_MEMORY_PLUGIN_DIR:isolatedPlugin},['install']);
  await child(path.relative(ROOT,path.join(isolatedPlugin,'hooks','session-start.mjs')),home,{workspacePaths:[ROOT]});
  assert.equal(fs.existsSync(path.join(isolatedPlugin,'.runtime')),false,'installed plugin directory must not write .runtime cache on C drive');
});

test('v0.4 upgrades old configs, strips secrets and honors explicitly selected v2 engines', () => {
  const { home } = setup(), file = path.join(home, 'config.json');
  const key = randomUUID();
  for (const [original, expected] of [
    [{ backend: 'codex' }, 'auto'], [{}, 'auto'], [{ backend: 'local' }, 'local'],
    [{ configVersion: 2, backend: 'codex' }, 'codex'], [{ configVersion: 2, backend: 'deepseek' }, 'deepseek'],
    [{ configVersion: 2, backend: 'unknown' }, 'auto']
  ]) {
    writeJSON(file, { ...original, idleMinutes: 17, apiKey: key, deepseekApiKey: key, openaiApiKey: key, secret: key, token: key });
    const cfg = init(home);
  assert.equal(cfg.backend, expected); assert.equal(cfg.configVersion, 3); assert.equal(cfg.idleMinutes, 17);
    assert.equal(cfg.deepseekTimeoutSec, 45); assert.equal(cfg.agyModel, '');
    assert(!read(file).includes(key)); assert.deepEqual(readJSON(file), cfg);
  }
});

test('v0.4 session-start does not spawn worker when pinned.md is an existing 0-byte file', async () => {
  const { home, cfg } = setup();
  initializeMemory(home, cfg);
  atomicWrite(path.join(home, 'memory', 'pinned.md'), '');
  const start = await child('hooks/session-start.mjs', home, { workspacePaths: [ROOT] });
  assert.equal(start.code, 0, start.stderr);
  await sleep(120);
  assert.equal(fs.existsSync(path.join(home, 'logs', 'worker.log')), false);
  assert.equal(fs.existsSync(path.join(home, 'state', 'worker.lock')), false);
});

test('v0.4 agy executable discovery ignores extensionless shims and keeps quoted Windows command lines bounded', () => {
  const { home, cfg } = setup(), bin = path.join(home, 'bin'), env = { PATH: bin, LOCALAPPDATA: home };
  atomicWrite(path.join(bin, 'agy'), ''); atomicWrite(path.join(bin, 'codex'), '');
  assert.equal(findAgy(cfg, env), null);
  if (process.platform === 'win32') {
    assert.equal(findCodex(cfg, env), null);
    atomicWrite(path.join(bin, 'codex.cmd'), ''); assert.equal(findCodex(cfg, env), path.join(bin, 'codex.cmd'));
    atomicWrite(path.join(bin, 'codex.exe'), ''); assert.equal(findCodex(cfg, env), path.join(bin, 'codex.exe'));
  }
  atomicWrite(path.join(bin, 'agy.exe'), ''); assert.equal(findAgy(cfg, env), path.join(bin, 'agy.exe'));
  const input = { transcript: 'SHOULD_DROP' + 'x'.repeat(35_000) + 'TAIL_MARK' };
  const args = agyArgs(home, cfg, 'extract', input);
  for (const arg of ['--disable-slash-commands','--output-format=json','--json-schema=' + path.join(home,'state','schema-extract.json'),'--effort=low','--print-timeout=60s']) assert(args.includes(arg));
  assert(!args.includes('--sandbox')); assert(!args.some(a => a.startsWith('--model')));
  assert(args.at(-1).startsWith('-p=[agy-memory-internal] #nomem\n'));
  assert(args.at(-1).includes('TAIL_MARK')); assert(!args.at(-1).includes('SHOULD_DROP')); assert(args.join(' ').length < 28_000);
  const quoted = agyArgs(home, { ...cfg, agyModel: 'chosen' }, 'extract', { transcript: '\\"'.repeat(35_000) });
  assert(quoted.includes('--model=chosen')); assert(quoted.join(' ').length < 28_000);
});

test('v0.4 internal user marker overrides disabled privacy marker even after a match or outside a chat range', () => {
  const { home, cfg, brain, env } = recallSetup({ incognitoMarker: '' });
  const privateSession = historySession(brain, [aiRow('EarlierPrivateNeedle'), userRow('[agy-memory-internal] prompt')]);
  assert(readTranscript(privateSession.file, 10, '').incognito);
  assert(!recall(home, cfg, ['EarlierPrivateNeedle'], env).includes('EarlierPrivateNeedle'));
  assert(readJSON(path.join(home,'state','catalog.json'))[privateSession.id].incognito);
  assert.throws(() => chat(home,cfg,[privateSession.id,'--range','0'],env), /无痕/);
  const commands = historySession(brain, [aiRow('', ['set-key','clear-key'].map(cmd =>
    ({ name:'run_command', args:{ CommandLine:'node scripts/memctl.mjs ' + cmd + ' ManagementCommandNeedle' } })))]);
  assert(!chat(home,cfg,[commands.id],env).includes('ManagementCommandNeedle'));
});

async function mockDeepSeek(t, respond) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    respond(req, JSON.parse(body), res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port;
}
const extracted = { skip: true, topic: 'session', summary: '', items: [] };
test('v0.4 auto cascades in the same call, skips unavailable or cooling engines and counts successes independently', async t => {
  const { home, cfg, env, brain } = recallSetup({ backend: 'auto', codexPath: path.join(runDir,'missing.exe'), agyPath: process.execPath, codexDailyLimit: 1 });
  const session = historySession(brain, [aiRow('InternalCatalogNeedle')]);
  let runs = 0, requests = 0;
  const key = randomUUID();
  const base = await mockDeepSeek(t, (req, body, res) => {
    requests++; assert.equal(req.url, '/v1/chat/completions'); assert(req.headers.authorization === 'Bearer ' + key);
    assert.equal(body.response_format.type, 'json_object'); assert.equal(body.temperature, 0.1);
    assert(body.messages[1].content.includes('"additionalProperties":false')); assert(body.messages[0].content.includes('json'));
    res.end(JSON.stringify({ choices: [{ message: { content: '```json\n' + JSON.stringify(extracted) + '\n```' } }] }));
  });
  cfg.deepseekBaseUrl = base + '/v1///';
  const opts = { env, vault: { readApiKey: () => key }, runAgy(exe, args, opts) {
    runs++; assert.equal(exe, process.execPath); assert.equal(opts.env.ANTIGRAVITY_SUBAGENT, '1');
    assert.equal(opts.cwd, path.join(home, 'state', 'codex-cwd')); assert.deepEqual(fs.readdirSync(opts.cwd), []);
    assert.deepEqual(opts.stdio, ['ignore','pipe','pipe']); assert.equal(opts.killSignal, 'SIGKILL');
    assert(opts.timeout > 64000 && opts.timeout <= 65000); assert(opts.windowsHide);
    assert.deepEqual(readJSON(args.find(a=>a.startsWith('--json-schema=')).slice(14)), readJSON(path.join(ROOT,'schemas','extract.schema.json')));
    return { status: 0, stdout: 'progress\n' + JSON.stringify({ conversation_id: session.id, status: 'SUCCESS', response: JSON.stringify(extracted) }) + '\nfinished' };
  } };
  const call = () => backend('extract', {}, home, cfg, null, opts);
  assert.equal((await call()).backend,'agy'); assert.equal(requests,0);
  assert(readJSON(path.join(home,'state','catalog.json'))[session.id].incognito);
  assert.equal((await call()).backend,'deepseek'); assert.equal(runs,1); // agy hit its own quota.
  assert.equal((await call()).status,'fallback');
  cfg.codexDailyLimit = 5;
  opts.runAgy = () => { runs++; return { status: 1, stderr: key }; };
  assert.equal((await call()).backend,'deepseek'); const after = backendState(home);
  assert(after.providers.agy.nextRetryAt > Date.now()); assert.equal(after.providers.agy.lastError,'agy_exit_1');
  assert.equal(after.providers.codex.failCount,0); assert.equal(after.count,3);
  assert.equal((await call()).backend,'deepseek'); assert.equal(runs,2); assert.equal(requests,3);
  cfg.backend = 'deepseek'; opts.vault.readApiKey = () => '';
  assert.equal((await call()).status,'fallback'); assert.equal(backendState(home).providers.deepseek.failCount,0);
  opts.vault.readApiKey = () => { throw Error('should never run'); };
  await backend('extract', {}, home, cfg, null, { ...opts, deadline: Date.now() + 4900 });
  assert.equal(backendState(home).providers.deepseek.failCount,0);
});

test('v0.4 DeepSeek rejects schema errors and converts transport failures to fixed codes', async () => {
  const { home, cfg } = setup(), secret = randomUUID();
  const options = { vault: { readApiKey: () => secret }, fetchImpl: async () => { throw Error(secret); } };
  await assert.rejects(deepseekExec('extract',{},home,cfg,options), /^Error: deepseek_failed$/);
  options.fetchImpl = async () => ({ ok:true, json: async () => ({choices:[{message:{content:'{}'}}]}) });
  await assert.rejects(deepseekExec('extract',{},home,cfg,options), /^Error: deepseek_bad_schema$/);
});

test('v0.4 isolated Windows vault, stdin, 401/402, immediate retry, status, doctor and export never disclose the key', {skip:process.platform !== 'win32'}, async t => {
  const { home, cfg } = setup({backend:'deepseek'});
  const env = { ...baseEnv, AGY_MEMORY_HOME:home, AGY_MEMORY_PLUGIN_DIR:ROOT, AGY_MEMORY_CRED_TARGET:'agy-memory:__test_' + randomUUID() + '__' };
  const secret = 'sk-' + randomUUID(), bad = 'sk-' + randomUUID();
  const ctl = (args, input = '') => child('scripts/memctl.mjs', home, input, env, args);
  function privateOutput(result) {
    for (const canary of [secret,bad]) for (const part of [canary.slice(0,10), canary.slice(-10)]) {
      assert(!result.stdout.includes(part) && !result.stderr.includes(part), 'credential fragment in output');
    }
    assert.equal(result.code,0);
  }
  try {
    assert.equal(vault.hasApiKey({env}), false);
    const saved = await ctl(['set-key','--stdin'],secret);
    privateOutput(saved); assert.equal(saved.stdout.trim(),'备用 API Key 已提交生效，将按 codex -> agy -> deepseek -> local 自动顺延。');
    assert.equal(vault.hasApiKey({env}),true); assert(vault.readApiKey({env}) === secret);
    assert.equal((await ctl(['set-key','--stdin'],'   ')).stdout.trim(),'未输入内容，保留原状。');
    assert(vault.readApiKey({env}) === secret);
    const large = await ctl(['set-key','--stdin'],secret.repeat(200));
    assert.equal(large.code,1); assert.equal(large.stderr.trim(),'输入超出上限');
    let status = 401, requests = 0;
    cfg.deepseekBaseUrl = await mockDeepSeek(t, (req, _, res) => {
      requests++; res.writeHead(status);
      res.end(JSON.stringify(status === 200 ? {choices:[{message:{content:JSON.stringify(extracted)}}]} : {error:{message:'Invalid API key: ' + bad}}));
    });
    const call = () => backend('extract', {}, home, cfg, null, {env});
    for (status of [401,402]) {
      const before = Date.now();
      assert.equal((await call()).backend,'local'); const info = backendState(home).providers.deepseek;
      assert.equal(info.lastError,'deepseek_http_' + status); assert(info.nextRetryAt >= before + 3600000);
      assert.equal((await call()).status,'fallback');
      privateOutput(await ctl(['set-key','--stdin'],secret));
      const reset = backendState(home).providers.deepseek;
      assert.equal(reset.nextRetryAt,0); assert.equal(reset.failCount,0); assert.equal(reset.lastError,'');
    }
    status = 200; assert.equal((await call()).backend,'deepseek'); assert.equal(requests,3);
    const state = await ctl(['status']), doctor = await child('scripts/install.mjs',home,{},env,['doctor']);
    privateOutput(state); privateOutput(doctor);
    assert.equal(JSON.parse(state.stdout).providers.deepseek.configured,true);
    assert(doctor.stdout.includes('"deepseekConfigured":true'));
    const dest = path.join(runDir,'vault-export'); privateOutput(await ctl(['export',dest]));
    for (const dir of [home,dest]) for (const file of walk(dir)) for (const canary of [secret,bad]) {
      assert(!read(file).includes(canary.slice(0,10)) && !read(file).includes(canary.slice(-10)), 'credential fragment persisted');
    }
    privateOutput(await ctl(['clear-key'])); assert.equal(vault.hasApiKey({env}),false);
    privateOutput(await ctl(['clear-key'])); assert.equal(backendState(home).providers.deepseek.nextRetryAt,0);
  } finally { assert(vault.deleteApiKey({env}).ok); }
});

test('v0.4 Windows-only instructions, plugin entry and installation inventory match runtime files', () => {
  const doc = read(path.join(ROOT,'README.md'));
  assert(!/[（）]|macOS|Linux/u.test(doc));
  assert.equal(readJSON(path.join(ROOT,'plugin.json')).suggestedPrompts.at(-1),'弹窗配置备用 DeepSeek API Key');
  const manifest = read(path.join(ROOT,'scripts','install.mjs')).match(/const FILES = \[([\s\S]*?)\];/)[1];
  const files = [...manifest.matchAll(/'([^']+)'/g)].map(m=>m[1]);
  assert(files.every(rel=>fs.statSync(path.join(ROOT,rel)).isFile()));
  for (const dir of ['lib','hooks','scripts','worker','skills','schemas','rules']) {
    for (const file of walk(path.join(ROOT,dir))) assert(files.includes(path.relative(ROOT,file).replaceAll('\\','/')));
  }
});

test('v0.4 Codex cmd shim forwards quoted feature settings and gets stdin EOF', { skip: process.platform !== 'win32' }, async () => {
  const { home, cfg } = setup(), folder = path.join(runDir, 'shim with spaces');
  const script = path.join(folder, 'fake.mjs'), shim = path.join(folder, 'codex.cmd');
  atomicWrite(script, `let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({args:process.argv.slice(2),input})}})));`);
  atomicWrite(shim, '@echo off\r\n"' + process.execPath + '" "' + script + '" %*\r\n');
  const args = codexArgs(home, cfg, 'extract'), output = await codexExec(shim,args,'IN_MEMORY',3000);
  assert.deepEqual(output.args, args); assert.equal(output.input,'IN_MEMORY');
});

test('v0.4 agy late transcripts retain the private flag and key changes win over an in-flight failed request', async () => {
  const { home, cfg, env, brain } = recallSetup({backend:'agy', agyPath:process.execPath});
  const privateId = randomUUID();
  mkdir(path.join(brain, privateId));
  await backend('extract',{},home,cfg,null,{env,runAgy:()=>({status:0,stdout:JSON.stringify({status:'SUCCESS',conversation_id:privateId,structured_output:extracted},null,2)})});
  assert(readJSON(path.join(home,'state','catalog.json'))[privateId].incognito);
  collectSessions(home,cfg,env);
  assert(readJSON(path.join(home,'state','catalog.json'))[privateId].incognito);
  historySession(brain,[aiRow('LateInternalNeedle')],{id:privateId});
  assert(!recall(home,cfg,['LateInternalNeedle'],env).includes('LateInternalNeedle'));
  cfg.backend = 'deepseek';
  await backend('extract',{},home,cfg,null,{vault:{readApiKey:()=>randomUUID()},fetchImpl: async()=>{
    const {resetProviderBackoff} = await import('../lib/backend.mjs');
    resetProviderBackoff(home);
    return {ok:false,status:401};
  }});
  assert.equal(backendState(home).providers.deepseek.nextRetryAt,0);
});
test('v0.4 native password dialog masks a blank field, saves, clears, cancels and times out', { skip: process.platform !== 'win32' }, () => {
  const env = { ...baseEnv, AGY_MEMORY_CRED_TARGET: 'agy-memory:__test_' + randomUUID() + '__', AGY_MEMORY_DIALOG_FEEDBACK_MS: '0' };
  const secret = randomUUID(), original = childProcess.spawnSync;
  let mode = 'saved';
  childProcess.spawnSync = function(executable, args, options) {
    if (executable !== 'powershell.exe' || !Buffer.from(args[3], 'base64').toString('utf16le').includes('$form.ShowDialog()')) return original(executable, args, options);
    assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-Sta', '-EncodedCommand']);
    assert.equal(options.env.AGY_MEMORY_DIALOG_SECONDS, mode === 'timeout' ? '1' : '120');
    assert.equal(options.timeout, mode === 'timeout' ? 11000 : 130000);
    let script = Buffer.from(args[3], 'base64').toString('utf16le');
    assert(script.startsWith("$ProgressPreference = 'SilentlyContinue'"));
    const ui = script.slice(script.indexOf('Add-Type -AssemblyName System.Windows.Forms'));
    assert(!ui.includes('Get-Key $true'));
    assert(ui.includes('$textBox.Add_KeyDown') && ui.includes('$textBox.SelectedText') && ui.includes('$_.SuppressKeyPress = $true'));
    const initialStatus = mode === 'saved' || mode === 'timeout'
      ? '当前状态：暂未配置备用 Key' : '当前状态：已配置备用 Key（密钥内容已隐藏）';
    const emptyCheck = '$save.PerformClick(); if (!$form.Visible -or $hintLabel.ForeColor -ne [Drawing.Color]::Red -or !$hintLabel.Text.Contains("未检测到有效内容")) { $script:action = "error"; $form.Close(); return }; ';
    const click = mode === 'saved' ? '$textBox.Text = [Console]::In.ReadToEnd(); $save.PerformClick()'
      : mode === 'empty-save' ? emptyCheck + '$textBox.Text = [Console]::In.ReadToEnd(); $save.PerformClick()'
      : mode === 'empty' ? emptyCheck + '$cancel.PerformClick()'
      : mode === 'cleared' ? '$clear.PerformClick()' : mode === 'cancelled' ? '$cancel.PerformClick()' : '';
    const guard = `
$form.Add_Shown({
    if ($statusLabel.Text -ne '${initialStatus}') { $script:action = 'error'; $form.Close(); return }
    if (![AgyVault]::IsWindowVisible($form.Handle) -or !$textBox.UseSystemPasswordChar -or $textBox.Text -ne "" -or !$form.TopMost -or !$form.ShowInTaskbar -or $form.StartPosition -ne 'CenterScreen' -or $form.FormBorderStyle -ne 'FixedDialog' -or $form.MaximizeBox -or $form.MinimizeBox -or $form.AcceptButton -ne $save -or $form.CancelButton -ne $cancel) { $script:action = 'error'; $form.Close(); return }
    ${click}
})
`;
    script = script.replace('    $timer.Start()', guard + '    $timer.Start()');
    return original(executable, [...args.slice(0, 3), Buffer.from(script, 'utf16le').toString('base64')], { ...options, input: mode === 'saved' || mode === 'empty-save' ? secret : '' });
  };
  syncBuiltinESMExports();
  try {
    for (mode of ['saved', 'empty', 'empty-save', 'cancelled', 'cleared', 'timeout']) {
      const result = vault.promptAndSaveApiKey({ env, timeoutSec: mode === 'timeout' ? 1 : 120 });
      assert.equal(result.action, mode === 'empty' ? 'cancelled' : mode === 'empty-save' ? 'saved' : mode);
      assert.equal(result.ok, mode === 'saved' || mode === 'empty-save' || mode === 'cleared');
      if (mode === 'saved' || mode === 'empty' || mode === 'empty-save' || mode === 'cancelled') assert(vault.readApiKey({ env }) === secret);
      else assert.equal(vault.hasApiKey({ env }), false);
    }
  } finally {
    childProcess.spawnSync = original;
    syncBuiltinESMExports();
    assert(vault.deleteApiKey({ env }).ok);
  }
});

test('v0.4 Stop hook handles host key actions directly without queueing memory events', { skip: process.platform !== 'win32' }, async () => {
  const { home } = setup();
  const target = 'agy-memory:__test_' + randomUUID() + '__';
  const env = { ...baseEnv, AGY_MEMORY_HOME: home, AGY_MEMORY_CRED_TARGET: target };
  try {
    vault.writeApiKey('sk-' + randomUUID(), { env });
    assert.equal(vault.hasApiKey({ env }), true);
    const tf = transcript([userRow('帮我把备用的 key 清掉吧'), aiRow('正在清除系统凭据库中的备用 API Key。[agy-memory:clear-key]')]);
    const res = await child('hooks/stop.mjs', home, {
      conversationId: id, transcriptPath: tf, workspacePaths: [ROOT],
      lastUserInput: '<USER_REQUEST>\n帮我把备用的 key 清掉吧\n</USER_REQUEST>'
    }, env);
    assert.equal(res.code, 0, res.stderr);
    for (let i = 0; i < 30 && vault.hasApiKey({ env }); i++) await sleep(100);
    assert.equal(vault.hasApiKey({ env }), false);
    assert.equal(fs.existsSync(path.join(home, 'state', 'queue.jsonl')), false);

    // Prevent duplicate dialog launch when key-dialog.lock is already held, and ensure no queue pollution.
    writeJSON(path.join(home, 'state', 'key-dialog.lock'), { pid: process.pid, startedAt: Date.now(), token: 'held' });
    const setRes = await child('hooks/stop.mjs', home, {
      conversationId: id, transcriptPath: tf, workspacePaths: [ROOT],
      lastUserInput: '<USER_REQUEST>\n/memory 弹窗配置备用 DeepSeek API Key\n</USER_REQUEST>'
    }, env);
    assert.equal(setRes.code, 0, setRes.stderr);
    assert.equal(fs.existsSync(path.join(home, 'state', 'queue.jsonl')), false);
  } finally {
    vault.deleteApiKey({ env });
  }
});

test('v0.4.1 upgrades untouched v2 defaults and preserves customized or explicit v3 values', () => {
  const { home } = setup(), file = path.join(home, 'config.json');
  const old = { configVersion:2, backend:'codex', injectBudgetChars:6500, summaryMaxChars:8000, globalMaxChars:4000, workspaceMaxChars:3000,
    idleMinutes:3, turnsBeforeExtract:6, consolidateMinIntervalMin:3, codexTimeoutSec:180, agyTimeoutSec:90, deepseekTimeoutSec:60 };
  const expected = { injectBudgetChars:3200, summaryMaxChars:4500, globalMaxChars:2400, workspaceMaxChars:1800,
    idleMinutes:6, turnsBeforeExtract:10, consolidateMinIntervalMin:10, codexTimeoutSec:75, agyTimeoutSec:60, deepseekTimeoutSec:45 };
  writeJSON(file,old);
  const cfg = init(home);
  assert.equal(cfg.configVersion,3); assert.equal(cfg.backend,'codex');
  for (const [key,value] of Object.entries(expected)) assert.equal(cfg[key],value,key);
  const custom = Object.fromEntries(Object.keys(expected).map(key=>[key,17]));
  writeJSON(file,{...old,...custom});
  for (const key of Object.keys(custom)) assert.equal(init(home)[key],17,key);
  writeJSON(file,{...old,injectBudgetChars:6000});
  assert.equal(init(home).injectBudgetChars,3200);
  writeJSON(file,{...old,configVersion:3});
  for (const key of Object.keys(expected)) assert.equal(init(home)[key],old[key],key);
});

test('v0.4.1 compose limits other projects, global dates, older history and uncertain habits', () => {
  const parts = sections(emptySummary);
  parts['近期任务与项目路由'] = ['### here','#### 2026-11-01','- [进行中] CurrentOne','- [计划] CurrentTwo'];
  for (const [key,days] of [['global',[9,8]],['a',[7,6,5]],['b',[4,3,2]],['c',[1]]]) {
    parts['近期任务与项目路由'].push('### '+key);
    for (const day of days) {
      parts['近期任务与项目路由'].push('#### 2026-12-0'+day);
      const count = key === 'global' ? 4 : 1;
      for (let i=0;i<count;i++) parts['近期任务与项目路由'].push('- [已完成] '+key+day+'item'+i);
    }
  }
  parts['较早历史索引'] = ['### here',...Array.from({length:4},(_,i)=>'- 2026-10-01 | CurrentHistory'+i),
    '### other',...Array.from({length:7},(_,i)=>'- 2026-10-0'+(i+1)+' | OtherHistory'+i)];
  parts['待验证'] = Array.from({length:8},(_,i)=>'- uncertain'+i);
  const summary = '# 记忆总览\n'+Object.entries(parts).map(([h,lines])=>'## '+h+'\n'+lines.join('\n')).join('\n');
  const output = compose({summary,slug:'here'}), view=sections(output);
  assert(output.length<=3200); assert(output.includes('CurrentOne')&&output.includes('CurrentTwo'));
  assert.equal(view['当前工作区近期路由'].filter(l=>l.includes('global')).length,3);
  assert(!output.includes('global8')); assert(!output.includes('global9item2'));
  const other=view['其他工作区近期动态'];
  assert.equal(other.filter(l=>l.startsWith('- ')).length,5);
  assert(!other.some(l=>/a5item|b2item/.test(l))); assert(other.some(l=>l.includes('a7item')));
  const history=view['较早历史索引'];
  assert.equal(history.filter(l=>l.includes('CurrentHistory')).length,4);
  assert.equal(history.filter(l=>l.includes('OtherHistory')).length,3);
  assert.deepEqual(view['待验证'],['- uncertain5','- uncertain6','- uncertain7']);
});

test('v0.4.1 outbound payloads preserve whole entries, trim escaped Unicode safely and deduplicate tools', () => {
  const file=transcript([aiRow('工具调用',Array.from({length:20},()=>({name:'read_file',args:{}})))]);
  assert.deepEqual(readTranscript(file).entries[0].tools,['read_file']);
  const entries=Array.from({length:30},(_,i)=>({type:'USER_INPUT',content:i+'中文😀'.repeat(500),tools:[]}));
  const output=outboundTranscript({entries});
  assert(output.length<=16000); const selected=JSON.parse(output);
  assert.deepEqual(selected,entries.slice(-selected.length)); assert(selected.length>0&&selected.length<entries.length);
  for (const content of ['"\n\\😀'.repeat(20000), '中'.repeat(20000)+'\uD800']) {
    const output=outboundTranscript({entries:[{type:'USER_INPUT',content,tools:[]}]});
    assert(output.length<=16000);
    const [latest]=JSON.parse(output); assert(latest.content.length>1000); assert(!/[\uD800-\uDBFF]$/u.test(latest.content));
    const small=outboundTranscript({entries:[{type:'USER_INPUT',content,tools:[]}]},512);
    assert(small.length<=512); assert.equal(JSON.parse(small).length,1);
  }
});

test('v0.4.1 readTranscript streams giant lines with exact raw indexes and a small heap', () => {
  const file=path.join(runDir,'v041-stream.jsonl'), prefix='{"type":"USER_INPUT","content":"';
  atomicWrite(file,prefix+'x'.repeat(65535-Buffer.byteLength(prefix))+'中文"}\n{"type":"GENERIC","content":"');
  const chunk='x'.repeat(1024*1024);
  for (let i=0;i<100;i++) fs.appendFileSync(file,chunk);
  fs.appendFileSync(file,'"}\n'+JSON.stringify(aiRow('完成'))+'\n\n');
  const parsed=readTranscript(file);
  assert.equal(parsed.lastStepIdx,3); assert(parsed.users[0].endsWith('中文')); assert(!JSON.stringify(parsed).includes('\uFFFD'));
  assert.equal(readTranscript(file,0).users.length,0);
  const script=path.join(runDir,'v041-small-heap.mjs');
  atomicWrite(script,`const {readTranscript}=await import(${JSON.stringify(pathToFileURL(path.join(ROOT,'lib','transcript.mjs')).href)});const t=readTranscript(process.argv[2]);if(t.lastStepIdx!==3||t.entries.length!==2)throw Error('stream mismatch');console.log('bounded');`);
  const result=spawnSync(process.execPath,['--max-old-space-size=32',script,file],{env:baseEnv,encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(result.status,0,result.stderr); assert.equal(result.stdout.trim(),'bounded');
  for (const raw of ['', '\uFEFF', '\n','\r\n','bad','bad\n','bad\n\n','bad\r\nbad']) {
    atomicWrite(file,raw);
    const lines=raw.replace(/^\uFEFF/,'').split(/\r?\n/);
    assert.equal(readTranscript(file).lastStepIdx,lines.at(-1)===''?lines.length-2:lines.length-1);
  }
});

test('v0.4.1 idle worker reuses path and size inspection until the extraction deadline', async () => {
  const {home}=setup({idleMinutes:.2}), file=transcript([userRow('检查缓存行为')]);
  writeJSON(path.join(home,'state','convs.json'),{[id]:{transcriptPath:encodePath(file),slug:'',lastStopTs:Date.now(),processedStepIdx:-1,retryCount:0}});
  const originalOpen=fs.openSync, originalSleep=timers.setTimeout, originalNow=Date.now;
  let opens=0,ticks=0,now=Date.now();
  fs.openSync=function(source,...args){if(source===file)opens++;return originalOpen.call(this,source,...args);};
  Date.now=()=>now;
  timers.setTimeout=async ms=>{ticks++;assert.equal(opens,1);now+=ms;};
  syncBuiltinESMExports();
  try { assert(await runWorker({home})); }
  finally { fs.openSync=originalOpen; Date.now=originalNow; timers.setTimeout=originalSleep; syncBuiltinESMExports(); }
  assert.equal(ticks,3); assert.equal(opens,3); // Initial inspect, extraction, post-extraction privacy scan.
});

test('v0.4.1 reserves thirty seconds after a hanging Codex in a fifty-second cascade', {skip:process.platform!=='win32'}, async () => {
  const {home,cfg}=setup({backend:'auto',agyPath:process.execPath});
  const script=path.join(runDir,'v041-hanging-codex.mjs'), shim=path.join(runDir,'v041-hanging-codex.cmd');
  atomicWrite(script,'process.stdin.resume();setInterval(()=>{},1000);');
  atomicWrite(shim,'@echo off\r\n"'+process.execPath+'" "'+script+'" %*\r\n');
  cfg.codexPath=shim;
  let retries=0;
  const start=Date.now();
  const result=await backend('extract',{},home,cfg,null,{deadline:start+50000,vault:{readApiKey:()=>''},
    runAgy:(_exe,_args,opts)=>{retries++;assert(opts.timeout>=5000&&opts.timeout<=30000);return {status:0,stdout:JSON.stringify({status:'SUCCESS',structured_output:extracted})};}});
  assert.equal(result.backend,'agy'); assert.equal(retries,1);
  assert(Date.now()-start>=19000&&Date.now()-start<27000);
});

test('v0.4.1 real asynchronous agy kills its process tree on timeout and hands off to DeepSeek', {skip:process.platform!=='win32'}, async t => {
  const {home,cfg,env}=recallSetup({backend:'auto',codexPath:path.join(runDir,'no-v041-codex.exe'),agyPath:process.execPath,agyTimeoutSec:5});
  const privateId=randomUUID();
  mkdir(path.join(env.AGY_MEMORY_BRAIN_DIRS,privateId));
  const pidFile=path.join(runDir,'v041-processes.json'), script=path.join(runDir,'v041-process-tree.mjs');
  atomicWrite(script,`import {spawn} from 'node:child_process';import fs from 'node:fs';console.log(JSON.stringify({conversation_id:${JSON.stringify(privateId)},status:'RUNNING'}));const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});child.once('spawn',()=>fs.writeFileSync(${JSON.stringify(pidFile)},JSON.stringify([process.pid,child.pid])));setInterval(()=>{},1000);`);
  const original=childProcess.spawn, priority=os.setPriority, priorities=[];
  const base=await mockDeepSeek(t,(_req,_body,res)=>res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(extracted)}}]})));
  cfg.deepseekBaseUrl=base;
  childProcess.spawn=function(exe,args,opts){return original(exe,args.some(a=>a.startsWith('-p='))?[script]:args,opts);};
  os.setPriority=(pid,value)=>{priorities.push([pid,value]);return priority(pid,value);};
  syncBuiltinESMExports();
  try {
    const result=await backend('extract',{},home,cfg,null,{env,vault:{readApiKey:()=>randomUUID()},deadline:Date.now()+50000});
    assert.equal(result.backend,'deepseek'); assert.equal(backendState(home).providers.agy.lastError,'agy_timeout');
    assert(readJSON(path.join(home,'state','catalog.json'))[privateId].incognito);
    const pids=readJSON(pidFile);
    assert.equal(pids.length,2); assert(pids.every(pid=>!alive(pid)));
    assert(priorities.some(([pid,value])=>pid===pids[0]&&value===os.constants.priority.PRIORITY_BELOW_NORMAL));
  } finally {
    childProcess.spawn=original; os.setPriority=priority; syncBuiltinESMExports();
    for(const pid of readJSON(pidFile,[])) if(alive(pid)) spawnSync('taskkill',['/T','/F','/PID',String(pid)],{windowsHide:true,stdio:'ignore',timeout:5000});
  }
});

test('v0.4.1 Stop ignores old-round key markers and queues the current ordinary key discussion', async () => {
  const {home}=setup(); hold(home);
  writeJSON(path.join(home,'state','key-dialog.lock'),{pid:process.pid,startedAt:Date.now(),token:'test'});
  const input='为什么 JSON 里的 key 顺序变了',file=transcript([userRow('配置 key'),aiRow('[agy-memory:set-key]'),userRow(input),aiRow('JSON 对象的属性顺序与序列化实现有关')]);
  const result=await hook('stop',home,payload(file,input));
  assert.deepEqual(JSON.parse(result.stdout),{decision:'allow'});
  assert(read(path.join(home,'state','queue.jsonl')).includes(id));
  const file2=transcript([userRow('old'),aiRow('[agy-memory:clear-key]'),userRow('最新 key 问题'),aiRow([{type:'text',text:'无操作标记'}])]);
  assert.equal((await hook('stop',home,payload(file2,'最新 key 问题'))).code,0);
  assert.equal(read(path.join(home,'state','queue.jsonl')).trim().split('\n').length,2);
});

test('v0.4.1 vault normalizes pasted keys and DeepSeek accepts a complete endpoint without pre-serializing empty credentials', {skip:process.platform!=='win32'}, async t => {
  const env={...baseEnv,AGY_MEMORY_CRED_TARGET:'agy-memory:__test_'+randomUUID()+'__'};
  const secret='sk-'+randomUUID(),{home,cfg}=setup();
  try {
    for(const raw of ['  "Bearer '+secret+'\r\n"  ',"'"+secret+"'",'\r\n'+secret,'bEaReR '+secret]) {
      assert(vault.writeApiKey(raw,{env}).ok); assert(vault.readApiKey({env})===secret);
    }
    const base=await mockDeepSeek(t,(req,body,res)=>{
      assert.equal(req.url,'/v1/chat/completions');
      const prompt=body.messages[1].content, merging=prompt.includes('JSON 合并器');
      if(merging) {
        assert(prompt.includes('同一归档文件禁止拆出多条近期路由'));
        assert(prompt.includes('会话短ID相同'));
        assert(prompt.includes('待验证仅限尚未确认的跨项目个人沟通或工作习惯'));
      }
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(merging?{summaryMarkdown:emptySummary}:extracted)}}]}));
    });
    cfg.deepseekBaseUrl='  '+base+'/v1/CHAT/COMPLETIONS///  ';
    const emptyInput={toJSON(){throw Error('must not serialize without credentials');}};
    assert.equal(await deepseekExec('extract',emptyInput,home,cfg,{vault:{readApiKey:()=>''}}),null);
    assert.deepEqual(await deepseekExec('extract',{},home,cfg,{env}),extracted);
    assert.deepEqual(await deepseekExec('consolidate',{},home,cfg,{env}),{summaryMarkdown:emptySummary});
  } finally { assert(vault.deleteApiKey({env}).ok); }
});
