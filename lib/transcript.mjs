import path from 'node:path';
import { streamLines } from './io.mjs';
import { isSensitive, minimize, safeText, stripPrivate } from './redact.mjs';

const SHELL_KEYWORDS = new Set(['if', 'else', 'elif', 'fi', 'then', 'for', 'foreach', 'in', 'do', 'done', 'while', 'until', 'case', 'esac', 'switch', 'try', 'catch', 'finally', 'function', 'param', 'return', 'break', 'continue', 'true', 'false', 'cd', 'echo', 'set', 'export', 'unset', 'local']);
export function unpackArgs(args) {
  for (let i = 0; i < 3 && typeof args === 'string'; i++) {
    try { args = JSON.parse(args); } catch { return {}; }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    let cur = v;
    for (let i = 0; i < 2 && typeof cur === 'string' && cur.startsWith('"'); i++) {
      try { cur = JSON.parse(cur); } catch { break; }
    }
    out[k] = cur;
  }
  return out;
}
function visible(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n');
  return '';
}
export function cleanUser(text) {
  return stripPrivate(text).replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|SYSTEM_REMINDER)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '')
    .replace(/<\/?USER_REQUEST\b[^>]*>/gi, '').trim();
}
export const internalMarker = '[agy-memory-internal]';
export const isIncognito = (text, marker) => text.includes(internalMarker) || Boolean(marker && text.includes(marker));
export function readTranscript(file, processedStepIdx = -1, marker = '#nomem') {
  const entries = [], users = [], stats = [];
  let latestUser = '', incognito = false, lastStepIdx = -1;
  const found = streamLines(file, (line, index) => {
    let row;
    try { row = JSON.parse(line); } catch { return; }
    if (!row || !['USER_INPUT', 'PLANNER_RESPONSE'].includes(row.type)) return;
    const raw = visible(row.content ?? row.text ?? row.userInput);
    if (row.type === 'USER_INPUT' && isIncognito(raw, marker)) incognito = true;
    const text = row.type === 'USER_INPUT' ? cleanUser(raw) : stripPrivate(raw).replace(/<(thinking|think|analysis)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '');
    if (/^\s*\[agy-memory\]/.test(text)) return;
    if (row.type === 'USER_INPUT' && text) latestUser = text;
    if (index <= processedStepIdx) return;
    const tools = [];
    if (row.type === 'PLANNER_RESPONSE') {
      for (const call of Array.isArray(row.tool_calls) ? row.tool_calls : []) {
        const name = call.name ?? call.function?.name;
        if (typeof name === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(name) && safeText(name) === name) tools.push(name);
        const args = unpackArgs(call.args ?? call.function?.arguments);
        const rawCmd = stripPrivate(args.command ?? args.CommandLine ?? args.cmd);
        const verb = typeof rawCmd === 'string' ? rawCmd.replace(/^\s*&\s*/, '').trim().split(/[\s(|;{]+/)[0].replace(/^["']|["']$/g, '') : '';
        if (/^[a-z][a-z0-9_-]{0,24}$/i.test(verb) && !SHELL_KEYWORDS.has(verb.toLowerCase())) stats.push(verb);
        const target = stripPrivate(args.path ?? args.Path ?? args.file_path ?? args.TargetFile);
        const ext = typeof target === 'string' ? path.extname(target) : '';
        if (/^\.[a-z0-9]{1,10}$/i.test(ext)) stats.push(ext);
      }
    }
    if (row.type === 'USER_INPUT' && text) users.push(text);
    // Block a sensitive line before it can be sent out; never include tool args.
    const safe = text.split(/\r?\n/).filter(line => !isSensitive(line)).map(minimize).filter(line => !line.includes('[REDACTED')).join('\n');
    const content = row.type === 'PLANNER_RESPONSE' ? safe.slice(0, 1200) : safe;
    if (content || tools.length) entries.push({ type: row.type, content, tools: [...new Set(tools)] });
  }, index => { lastStepIdx = index; });
  if (!found) return { missing: true, incognito: false, lastStepIdx: processedStepIdx, entries: [], users: [], latestUser: '', stats: [] };
  if (incognito) return { missing: false, incognito, lastStepIdx, entries: [], users: [], latestUser: '', stats: [] };
  return { missing: false, incognito, lastStepIdx, entries, users, latestUser, stats };
}
export function outboundTranscript(transcript, maxChars = 16_000) {
  const selected = [];
  let size = 2;
  for (const entry of [...transcript.entries].reverse()) {
    const json = JSON.stringify(entry);
    if (size + json.length + (selected.length ? 1 : 0) > maxChars) {
      if (!selected.length) {
        const trimmed = { ...entry, content: '' };
        trimmed.tools = [...(entry.tools || [])];
        while (trimmed.tools.length && JSON.stringify([trimmed]).length > maxChars) trimmed.tools.pop();
        const room = maxChars - JSON.stringify(trimmed).length - 2;
        if (room >= 0) {
          let low = 0, high = Math.min(entry.content.length, room);
          while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            trimmed.content = entry.content.slice(0, mid).replace(/[\uD800-\uDBFF]$/u, '');
            if (JSON.stringify([trimmed]).length <= maxChars) low = mid;
            else high = mid - 1;
          }
          trimmed.content = entry.content.slice(0, low).replace(/[\uD800-\uDBFF]$/u, '');
          selected.unshift(trimmed);
        }
      }
      break;
    }
    selected.unshift(entry);
    size += json.length + (selected.length > 1 ? 1 : 0);
  }
  return JSON.stringify(selected);
}
