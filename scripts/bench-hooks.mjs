import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { ROOT, init } from '../lib/paths.mjs';
import { writeJSON, atomicWrite } from '../lib/io.mjs';
import { initializeMemory } from '../lib/store.mjs';
import { emptySummary, insertRecentRoute } from '../lib/summary.mjs';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-memory-bench-'));
const cfg = init(home);
writeJSON(path.join(home, 'config.json'), { ...cfg, backend: 'local' });
initializeMemory(home, cfg);
atomicWrite(path.join(home, 'memory', 'pinned.md'), '# 明确偏好\n## 全局\n- 用户偏好：回复先给结论\n');
let summary = emptySummary;
for (let i = 0; i < 15; i++) summary = insertRecentRoute(summary, { slug: i % 2 ? 'other-workspace' : 'global',
  date: `2026-11-${20 + i % 5}`, summary: `完成模块${i}验证；${'开发细节按需查阅。'.repeat(20)}` });
atomicWrite(path.join(home, 'memory', 'memory_summary.md'), summary);
// A live lock tests Stop's normal hot path without launching 22 waiting workers.
writeJSON(path.join(home, 'state', 'worker.lock'), { pid: process.pid, startedAt: Date.now(), token: 'benchmark' });
const payload = JSON.stringify({ conversationId: '12345678-abcd-1234-abcd-123456789012',
  transcriptPath: path.join(home, 'unused.jsonl'), workspacePaths: [ROOT], lastUserInput: '请继续实现' });
const env = { ...process.env, AGY_MEMORY_HOME: home, AGY_MEMORY_BRAIN_DIRS: path.join(home, 'empty-brain'),
  AGY_MEMORY_CRED_TARGET: 'agy-memory:__test_' + randomUUID() + '__', ANTIGRAVITY_SUBAGENT: '', ANTIGRAVITY_PARENT_CONVERSATION_ID: '' };
console.log(`Node ${process.version}; ${process.platform}; warmup=2; samples=20; direct spawnSync; real injection + queued Stop`);
const emptyScript = path.join(home, 'empty.mjs'), emptyTimes = [];
atomicWrite(emptyScript, '');
for (let i = 0; i < 22; i++) {
  const before = performance.now();
  const result = spawnSync(process.execPath, [emptyScript], { env, input: payload, encoding: 'utf8', windowsHide: true, timeout: 5000 });
  if (result.status !== 0) throw new Error('Node startup measurement failed');
  if (i >= 2) emptyTimes.push(performance.now() - before);
}
emptyTimes.sort((a, b) => a - b);
const emptyP95 = emptyTimes[Math.ceil(emptyTimes.length * .95) - 1];
writeJSON(path.join(home, 'node-startup-timings.json'), { times: emptyTimes, p95: emptyP95 });
console.log(`Empty Node cold start: p95=${emptyP95.toFixed(2)} ms`);
for (const [name, wallLimit, netLimit] of [['session-start', 160, 50], ['stop', 120, 35]]) {
  const times = [];
  for (let i = 0; i < 22; i++) {
    const before = performance.now();
    const result = spawnSync(process.execPath, [path.join(ROOT, 'hooks', `${name}.mjs`)], {
      env, input: payload, encoding: 'utf8', windowsHide: true, timeout: 5000
    });
    const elapsed = performance.now() - before;
    if (result.status !== 0 || result.stderr || !result.stdout) throw new Error(`${name}: hook failed`);
    const output = JSON.parse(result.stdout);
    if (name === 'stop' ? output.decision !== 'allow' : !output.injectSteps) throw new Error(`${name}: wrong output`);
    if (i >= 2) times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.ceil(times.length * .5) - 1], p95 = times[Math.ceil(times.length * .95) - 1];
  const netP95 = Math.max(0, p95 - emptyP95);
  const ok = p95 <= wallLimit && netP95 < netLimit;
  console.log(`${name}: p50=${p50.toFixed(2)} ms p95=${p95.toFixed(2)} ms (limit<=${wallLimit} ms) netP95=${netP95.toFixed(2)} ms (limit<${netLimit} ms) ${ok ? 'PASS' : 'FAIL'}`);
  writeJSON(path.join(home, `${name}-timings.json`), { times, p50, p95, wallLimit, netP95, netLimit });
  if (!ok) process.exitCode = 1;
}
console.log(`Benchmark data: ${home}`);
