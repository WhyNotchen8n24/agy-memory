import fs from 'node:fs';
import path from 'node:path';
import { hook, startWorker } from '../lib/hook-util.mjs';
import { memHome, config, workspace, registerWorkspace } from '../lib/paths.mjs';
import { read } from '../lib/io.mjs';
import { compose } from '../lib/compose.mjs';

await hook({}, payload => {
  const home = memHome(), cfg = config(home);
  const ws = workspace(payload.workspacePaths?.[0] || '');
  registerWorkspace(home, ws);
  const memory = name => read(path.join(home, 'memory', name), null);
  const summary = memory('memory_summary.md'), pinned = memory('pinned.md');
  const text = compose({ pinned: pinned || '', summary: summary || '',
    slug: ws.slug, archiveDir: path.join(home, 'rollouts'), budget: cfg.injectBudgetChars });
  let queued = false;
  try { queued = fs.statSync(path.join(home, 'state', 'queue.jsonl')).size > 0; } catch {}
  // A first-time migration may need Git. Let the short-lived worker handle it.
  if (summary === null || pinned === null || queued || fs.existsSync(path.join(home, 'state', 'pending'))) startWorker(home);
  return text ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : {};
});
