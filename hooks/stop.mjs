import fs from 'node:fs';
import path from 'node:path';
import { hook, startWorker } from '../lib/hook-util.mjs';
import { memHome, init, workspace, encodePath, excluded, conversationId } from '../lib/paths.mjs';
import { isExplicit } from '../lib/heuristics.mjs';
import { stripPrivate } from '../lib/redact.mjs';

await hook({ decision: 'allow' }, payload => {
  const home = memHome(), cfg = init(home);
  const ws = workspace(payload.workspacePaths?.[0] || '');
  if (fs.existsSync(path.join(home, 'state', 'paused')) || excluded(ws.path, cfg)) return;
  if (typeof payload.conversationId !== 'string' || typeof payload.transcriptPath !== 'string') return;
  const input = typeof payload.lastUserInput === 'string' ? payload.lastUserInput : '';
  const incognito = !!cfg.incognitoMarker && input.includes(cfg.incognitoMarker);
  const event = {
    conversationId: conversationId(payload.conversationId), transcriptPath: encodePath(payload.transcriptPath),
    workspace: encodePath(ws.path), ts: Date.now(),
    terminationReason: payload.terminationReason === 'USER_CANCELED' ? 'USER_CANCELED' : 'NORMAL',
    explicit: !incognito && payload.terminationReason !== 'USER_CANCELED' && isExplicit(stripPrivate(input)), incognito
  };
  fs.appendFileSync(path.join(home, 'state', 'queue.jsonl'), `${JSON.stringify(event)}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(home, 'state', 'pending'), '', { mode: 0o600 });
  startWorker(home);
});
