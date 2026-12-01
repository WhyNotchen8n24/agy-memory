import fs from 'node:fs';
import path from 'node:path';
import { hook, startWorker, startKeyAction } from '../lib/hook-util.mjs';
import { memHome, config, encodePath, excluded, conversationId } from '../lib/paths.mjs';
import { isExplicit } from '../lib/heuristics.mjs';
import { stripPrivate } from '../lib/redact.mjs';

function cleanPrompt(text) {
  return stripPrivate(text).replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|SYSTEM_REMINDER)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '')
    .replace(/<\/?USER_REQUEST\b[^>]*>/gi, '').trim();
}
function detectKeyAction(input, transcriptPath) {
  const line = cleanPrompt(input).replace(/^\/memory\s+/i, '').trim();
  if (line && line.length <= 48 && !/[?？\r\n]/.test(line)) {
    if (/^(?:请|帮我)?(?:弹窗|打开密码框|打开窗口)?(?:填入|配置|设置|更换|修改|更新|添加)(?:一下)?(?:备用\s*)?(?:DeepSeek\s*)?(?:API\s*)?Key[。！!]*$/i.test(line)) return 'set-key';
    if (/^(?:请|帮我)?(?:清除|删除|移除|清空)(?:一下)?(?:已有的?\s*|已存的?\s*)?(?:备用\s*)?(?:DeepSeek\s*)?(?:API\s*)?Key[。！!]*$/i.test(line)) return 'clear-key';
  }
  if (!/(?:key|密钥)/i.test(line) || typeof transcriptPath !== 'string') return '';
  let fd;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const size = fs.fstatSync(fd).size, len = Math.min(size, 16384), buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    let current = false, action = '';
    for (const line of buf.toString('utf8').split(/\r?\n/)) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (row?.type === 'USER_INPUT') { current = true; action = ''; }
      if (!current || row?.type !== 'PLANNER_RESPONSE') continue;
      const content = row.content ?? row.text;
      const text = typeof content === 'string' ? content : Array.isArray(content)
        ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n') : '';
      if (text.includes('[agy-memory:set-key]')) action = 'set-key';
      if (text.includes('[agy-memory:clear-key]')) action = 'clear-key';
    }
    return action;
  } catch {} finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
  return '';
}

await hook({ decision: 'allow' }, payload => {
  const home = memHome(), cfg = config(home);
  const input = typeof payload.lastUserInput === 'string' ? payload.lastUserInput : '';
  if (payload.terminationReason !== 'USER_CANCELED') {
    const keyAction = detectKeyAction(input, payload.transcriptPath);
    if (keyAction) { startKeyAction(home, keyAction); return; }
  }
  const ws = typeof payload.workspacePaths?.[0] === 'string' ? payload.workspacePaths[0] : '';
  const state = path.join(home, 'state');
  if (fs.existsSync(path.join(state, 'paused')) || excluded(ws, cfg)) return;
  if (typeof payload.conversationId !== 'string' || typeof payload.transcriptPath !== 'string') return;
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
