import fs from 'node:fs';
import path from 'node:path';
import { hook, startWorker } from '../lib/hook-util.mjs';
import { memHome, config, encodePath, excluded, conversationId } from '../lib/paths.mjs';
import { isExplicit } from '../lib/heuristics.mjs';
import { stripPrivate } from '../lib/redact.mjs';

await hook({ decision: 'allow' }, payload => {
  const home = memHome(), cfg = config(home);
  const ws = typeof payload.workspacePaths?.[0] === 'string' ? payload.workspacePaths[0] : '';
  const state = path.join(home, 'state');
  if (fs.existsSync(path.join(state, 'paused')) || excluded(ws, cfg)) return;
  if (typeof payload.conversationId !== 'string' || typeof payload.transcriptPath !== 'string') return;
  const input = typeof payload.lastUserInput === 'string' ? payload.lastUserInput : '';
  const incognito = input.includes('[agy-memory-internal]') || !!cfg.incognitoMarker && input.includes(cfg.incognitoMarker);
  const event = {
    conversationId: conversationId(payload.conversationId), transcriptPath: encodePath(payload.transcriptPath),
    workspace: encodePath(ws), ts: Date.now(),
    terminationReason: payload.terminationReason === 'USER_CANCELED' ? 'USER_CANCELED' : 'NORMAL',
    explicit: !incognito && payload.terminationReason !== 'USER_CANCELED' && isExplicit(stripPrivate(input)), incognito
  };
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  fs.appendFileSync(path.join(state, 'queue.jsonl'), `${JSON.stringify(event)}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'pending'), '', { mode: 0o600 });
  startWorker(home);
});
