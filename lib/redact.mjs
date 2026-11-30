import os from 'node:os';
import { sensitivePatterns } from './sensitive-words.mjs';

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function stripPrivate(value) {
  const text = String(value ?? '');
  const stack = [];
  let result = '', start = 0;
  for (const match of text.matchAll(/<\/?private\b[^>]*>|\[\/?nomem\]/gi)) {
    if (!stack.length) result += text.slice(start, match.index);
    const tag = match[0].toLowerCase();
    const kind = tag.startsWith('<') ? 'private' : 'nomem';
    if (!/^<\/|^\[\//.test(tag)) stack.push(kind);
    else if (stack.at(-1) === kind) stack.pop();
    start = match.index + match[0].length;
  }
  return result + (stack.length ? '' : text.slice(start));
}
export function redact(value) {
  let text = stripPrivate(value);
  const home = os.homedir();
  for (const form of [home, home.replaceAll('\\', '/'), home.replaceAll('\\', '\\\\')]) {
    if (form.length > 1) text = text.replace(new RegExp(escape(form), 'gi'), '<HOME>');
  }
  text = text.replace(/[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'<>]+/gi, '<HOME>')
    .replace(/\/(?:Users|home)\/[^/\s"'<>]+/g, '<HOME>');
  const rules = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, 'PRIVATE_KEY'],
    [/sk-[A-Za-z0-9_-]{16,}/g, 'KEY'],
    [/(?:ghp_|gho_|github_pat_)[A-Za-z0-9_]+/g, 'TOKEN'],
    [/AKIA[0-9A-Z]{16}/g, 'KEY'],
    [/xox[abpr]-[A-Za-z0-9-]+/g, 'TOKEN'],
    [/AIza[0-9A-Za-z_-]{35}/g, 'KEY'],
    [/Bearer\s+[\w.-]{20,}/gi, 'TOKEN'],
    [/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, 'JWT'],
    [/(?:password|passwd|pwd|secret|token|api[_-]?key|密码|口令|密钥)["']?\s*[:=：]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|\S+)/gi, 'SECRET'],
    [/(?<!\d)\d{17}[\dXx](?!\d)/g, 'ID'],
    [/(?<!\d)1[3-9]\d{9}(?!\d)/g, 'PHONE'],
    [/(?<!\d)\d{16,19}(?!\d)/g, 'ACCOUNT'],
    [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, 'URL_CREDENTIALS'],
    [/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, 'EMAIL']
  ];
  for (const [pattern, type] of rules) {
    // Avoid unanchored email/URL scans over huge code literals with no possible match.
    if ((type === 'EMAIL' || type === 'URL_CREDENTIALS') && !text.includes('@')) continue;
    if (type === 'URL_CREDENTIALS' && !text.includes('://')) continue;
    text = text.replace(pattern, `[REDACTED:${type}]`);
  }
  return text;
}
export function isSensitive(text) { return sensitivePatterns.some(pattern => pattern.test(String(text))); }
export function minimize(text) {
  return redact(text)
    .replace(/<HOME>(?:[\\/][^\s"'<>，。；]+)*/g, '<HOME>')
    .replace(/[A-Za-z]:[\\/][^\s"'<>，。；]*/g, '<PATH>')
    .replace(/\\\\[^\\\s]+\\[^\\\s]+(?:\\[^\s"'<>，。；]+)*/g, '<PATH>')
    .replace(/(?<![\w:])\/(?:Users|home|root|srv|var|etc|tmp|opt|mnt|Volumes|private|usr|proc|sys|dev)\b(?:\/[^\s"'<>，。；]*)*/g, '<PATH>');
}
export function forgotten(text, words = []) {
  const lower = text.toLocaleLowerCase();
  return words.some(word => word.trim().length >= 2 && lower.includes(word.trim().toLocaleLowerCase()));
}
export function safeText(value, words = [], max = Infinity) {
  const raw = stripPrivate(value);
  if (isSensitive(raw)) return '';
  const clean = minimize(raw).replace(/[\r\n]+/g, ' ').trim();
  if (!clean || /\[REDACTED|\[agy-memory\]/i.test(clean) || isSensitive(clean) || forgotten(clean, words)) return '';
  return clean.slice(0, max);
}
