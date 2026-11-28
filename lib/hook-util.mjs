import fs from 'node:fs';
import path from 'node:path';
import * as module from 'node:module';
import { spawn } from 'node:child_process';
import { ROOT } from './paths.mjs';
import { liveLock } from './io.mjs';

export function isSubagent(payload = {}, env = process.env) {
  if (env.ANTIGRAVITY_PARENT_CONVERSATION_ID || /^(1|true)$/i.test(env.ANTIGRAVITY_SUBAGENT || '')) return true;
  const merged = { ...payload, ...payload.common, ...payload.metadata };
  return [payload, payload.common, payload.metadata, merged].filter(Boolean).some(p =>
    p.isSubagent === true || p.subagent === true || !!p.parentConversationId || !!p.subagentId || p.nestingDepth > 0 ||
    (p.rootConversationId && p.conversationId && p.rootConversationId !== p.conversationId));
}
export function stdinJSON() {
  return new Promise(resolve => {
    let data = '', done = false;
    const finish = value => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.stdin.pause();
      process.stdin.removeListener('data', onData);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 1000);
    const onData = chunk => { data += chunk; if (data.length > 1024 * 1024) finish(null); };
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
    process.stdin.once('error', () => finish(null));
    process.stdin.once('end', () => {
      try {
        const value = JSON.parse(data);
        finish(value && typeof value === 'object' && !Array.isArray(value) ? value : null);
      } catch { finish(null); }
    });
  });
}
export async function hook(fallback, action) {
  let result = fallback;
  process.stdout.on('error', () => process.exit(0));
  try {
    if (!isSubagent()) {
      const payload = await stdinJSON();
      if (payload && !isSubagent(payload)) {
        try { module.enableCompileCache?.(path.join(ROOT, '.runtime', 'compile-cache')); } catch {}
        result = await action({ ...payload.common, ...payload.metadata, ...payload }) || fallback;
      }
    }
  } catch {}
  process.exitCode = 0;
  process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0));
}
export function startWorker(home) {
  if (fs.existsSync(path.join(home, 'state', 'paused')) || liveLock(path.join(home, 'state', 'worker.lock'))) return;
  const child = spawn(process.execPath, [path.join(ROOT, 'worker', 'worker.mjs')], {
    detached: true, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, AGY_MEMORY_HOME: home }
  });
  child.on('error', () => {});
  child.unref();
}
