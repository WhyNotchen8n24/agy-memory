import fs from 'node:fs';
import path from 'node:path';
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
  let lines;
  try { lines = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/); }
  catch { return { missing: true, incognito: false, lastStepIdx: processedStepIdx, entries: [], users: [], latestUser: '', stats: [] }; }
  const entries = [], users = [], stats = [];
  let latestUser = '', incognito = false;
  for (let index = 0; index < lines.length; index++) {
    let row;
    try { row = JSON.parse(lines[index]); } catch { continue; }
    if (!row || !['USER_INPUT', 'PLANNER_RESPONSE'].includes(row.type)) continue;
    const raw = visible(row.content ?? row.text ?? row.userInput);
    if (row.type === 'USER_INPUT' && isIncognito(raw, marker)) incognito = true;
    const text = row.type === 'USER_INPUT' ? cleanUser(raw) : stripPrivate(raw).replace(/<(thinking|think|analysis)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '');
    if (/^\s*\[agy-memory\]/.test(text)) continue;
    if (row.type === 'USER_INPUT' && text) latestUser = text;
    if (index <= processedStepIdx) continue;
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
    if (content || tools.length) entries.push({ type: row.type, content, tools });
  }
  if (incognito) return { missing: false, incognito, lastStepIdx: lines.at(-1) === '' ? lines.length - 2 : lines.length - 1, entries: [], users: [], latestUser: '', stats: [] };
  return { missing: false, incognito, lastStepIdx: lines.at(-1) === '' ? lines.length - 2 : lines.length - 1, entries, users, latestUser, stats };
}
export function outboundTranscript(transcript) {
  return JSON.stringify(transcript.entries).slice(-40_000);
}
