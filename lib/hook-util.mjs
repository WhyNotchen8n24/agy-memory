import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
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
  try {
    if (!isSubagent()) {
      const payload = await stdinJSON();
      if (payload && !isSubagent(payload)) {
        result = await action({ ...payload.common, ...payload.metadata, ...payload }) || fallback;
      }
    }
  } catch {}
  try { fs.writeSync(1, `${JSON.stringify(result)}\n`); } catch {}
  process.exit(0);
}
export function startWorker(home) {
  if (fs.existsSync(path.join(home, 'state', 'paused')) || liveLock(path.join(home, 'state', 'worker.lock'))) return;
  const { spawn } = createRequire(import.meta.url)('node:child_process');
  const child = spawn(process.execPath, [path.join(ROOT, 'worker', 'worker.mjs')], {
    detached: true, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, AGY_MEMORY_HOME: home }
  });
  child.on('error', () => {});
  child.unref();
}
export function startKeyAction(home, action) {
  if (action === 'set-key' && liveLock(path.join(home, 'state', 'key-dialog.lock'))) return;
  const { spawn } = createRequire(import.meta.url)('node:child_process');
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'memctl.mjs'), action], {
    detached: true, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, AGY_MEMORY_HOME: home }
  });
  child.on('error', () => {});
  child.unref();
}
