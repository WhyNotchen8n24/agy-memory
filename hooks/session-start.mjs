import fs from 'node:fs';
import path from 'node:path';
import { hook, startWorker } from '../lib/hook-util.mjs';
import { memHome, init, workspace, registerWorkspace } from '../lib/paths.mjs';
import { read } from '../lib/io.mjs';
import { compose } from '../lib/compose.mjs';
import { initializeMemory } from '../lib/store.mjs';

await hook({}, payload => {
  const home = memHome(), cfg = init(home);
  initializeMemory(home, cfg);
  const ws = workspace(payload.workspacePaths?.[0] || '');
  registerWorkspace(home, ws);
  const memory = name => read(path.join(home, 'memory', name));
  const text = compose({ pinned: memory('pinned.md'), summary: memory('memory_summary.md'),
    slug: ws.slug, archiveDir: path.join(home, 'rollouts'), budget: cfg.injectBudgetChars });
  let queued = false;
  try { queued = fs.statSync(path.join(home, 'state', 'queue.jsonl')).size > 0; } catch {}
  if (queued || fs.existsSync(path.join(home, 'state', 'pending'))) startWorker(home);
  return text ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : {};
});
