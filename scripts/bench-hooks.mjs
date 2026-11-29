import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { ROOT, init } from '../lib/paths.mjs';
import { writeJSON, atomicWrite } from '../lib/io.mjs';
import { initializeMemory } from '../lib/store.mjs';
import { emptySummary, insertRecentRoute } from '../lib/summary.mjs';

fs.mkdirSync(path.join(ROOT, '.runtime'), { recursive: true, mode: 0o700 });
const home = fs.mkdtempSync(path.join(ROOT, '.runtime', 'bench-'));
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
console.log(`Node ${process.version}; ${process.platform}; warmup=2; samples=20; direct spawnSync; real injection + queued Stop`);
for (const [name, limit] of [['session-start', 180], ['stop', 130]]) {
  const times = [];
  for (let i = 0; i < 22; i++) {
    const before = performance.now();
    const result = spawnSync(process.execPath, [path.join(ROOT, 'hooks', `${name}.mjs`)], {
      env: { ...process.env, AGY_MEMORY_HOME: home }, input: payload, encoding: 'utf8', windowsHide: true, timeout: 5000
    });
    const elapsed = performance.now() - before;
    if (result.status !== 0 || result.stderr || !result.stdout) throw new Error(`${name}: hook failed`);
    const output = JSON.parse(result.stdout);
    if (name === 'stop' ? output.decision !== 'allow' : !output.injectSteps) throw new Error(`${name}: wrong output`);
    if (i >= 2) times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.ceil(times.length * .5) - 1], p95 = times[Math.ceil(times.length * .95) - 1];
  console.log(`${name}: p50=${p50.toFixed(2)} ms p95=${p95.toFixed(2)} ms limit=${limit} ms ${p95 <= limit ? 'PASS' : 'FAIL'}`);
  writeJSON(path.join(home, `${name}-timings.json`), { times, p50, p95, limit });
  if (p95 > limit) process.exitCode = 1;
}
console.log('Benchmark data retained under .runtime/ for manual cleanup.');
