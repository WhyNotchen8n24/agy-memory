import { safeText } from './redact.mjs';
import { insertRecentRoute, STATUS, limitSummary } from './summary.mjs';

const explicitZH = /^(?:请)?(?:帮我)?记住[：:,\s]|(?:以后|今后)(?:回复|回答|对话|都|一律|不要|别再)|(?:永远不要|千万别再|我习惯|我更喜欢|偏好用)/u;
const explicitEN = /^(?:please\s+)?remember\s*[:,\s]|^from now on\b|\bi prefer\b|\balways reply\b|\bnever do\b/i;
export const isExplicit = text => typeof text === 'string' && (explicitZH.test(text.trim()) || explicitEN.test(text.trim()));
export function preference(text, words = []) {
  if (!isExplicit(text)) return '';
  const clean = safeText(text, words);
  if (!clean) return '';
  const body = clean.replace(/^(?:请)?(?:帮我)?记住[：:,\s]+/u, '')
    .replace(/^(?:please\s+)?remember\s*[:,\s]+/i, '')
    .replace(/^(?:以后|今后)/u, '').replace(/^from now on[,\s]*/i, '')
    .replace(/我更喜欢|我习惯|偏好用/g, '偏好')
    .replace(/永远不要|千万别再/g, '避免')
    .replace(/\bi prefer\b/gi, 'Preference:').replace(/\balways reply\b/gi, 'Reply style:').replace(/\bnever do\b/gi, 'Avoid:');
  return body ? `用户偏好：${body}`.slice(0, 120) : '';
}
const item = (text, category = 'tooling') => ({ text, category, scope: 'global', status: 'habit', confidence: 0.4 });
function top(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name]) => name).join('、');
}
export function localExtract(transcript, words = []) {
  const items = transcript.users.filter(text => !/(?:这个项目|当前项目|本项目|本仓库|\bthis\s+(?:project|repo|workspace)\b)/iu.test(text))
    .map(text => preference(text, words)).filter(Boolean).map(text => item(text, 'preference'));
  const joined = transcript.entries.filter(e => e.type === 'USER_INPUT').map(e => e.content).join('');
  const tools = top(transcript.entries.flatMap(e => e.tools));
  const stats = top(transcript.stats);
  if (joined) items.push(item(/[\u4e00-\u9fff]/u.test(joined) ? '待验证：主要使用中文交流' : '待验证：主要使用英文交流', 'preference'));
  if (tools) items.push(item(`常用工具：${tools}`));
  if (stats) items.push(item(`常用命令或文件后缀：${stats}`));
  return { skip: false, topic: 'session', summary: '', items };
}
const STAT_PREFIXES = ['常用工具：', '常用命令或文件后缀：', '待验证：主要使用'];
export function appendUnverified(global, texts, maxChars = Infinity) {
  const normalized = text => text.replace(/\s+/g, '').toLowerCase();
  const [before, after = ''] = global.split('## 待验证');
  let old = after.split('\n').filter(line => line.startsWith('- '));
  const otherSections = new Set(before.split('\n').filter(line => line.startsWith('- ')).map(line => normalized(line.slice(2))));
  for (const text of texts) {
    if (otherSections.has(normalized(text))) continue;
    const statPrefix = STAT_PREFIXES.find(p => text.startsWith(p));
    if (statPrefix) old = old.filter(line => !line.slice(2).startsWith(statPrefix));
    if (!old.some(line => normalized(line.slice(2)) === normalized(text))) old.push(`- ${text}`);
  }
  let lines = old.slice(-20);
  while (lines.length && `${before}## 待验证\n${lines.join('\n')}\n`.length > maxChars) lines.shift();
  return `${before}## 待验证\n${lines.join('\n')}${lines.length ? '\n' : ''}`;
}
export function localConsolidate(input, cfg) {
  const key = text => text.replace(/\s+/g, '').toLowerCase();
  const pinned = new Set((input.pinned || '').split('\n').filter(line => line.startsWith('- ')).map(line => key(line.slice(2))));
  let summaryMarkdown = input.currentSummary;
  const texts = [];
  for (const roll of input.rollouts) {
    texts.push(...roll.items.filter(item => item.scope === 'global').map(item => item.text).filter(text => !pinned.has(key(text))));
    const tasks = roll.items.filter(item => item.scope === 'task');
    const summary = safeText(roll.summary || tasks.map(item => item.text).join('；'), input.forget, 120);
    if (summary) summaryMarkdown = insertRecentRoute(summaryMarkdown, { slug: roll.slug || 'global', date: roll.date,
      status: STATUS[tasks.at(-1)?.status] || '已完成', summary, rolloutRelPath: roll.file, topic: roll.topic === 'session' ? '' : roll.topic }, cfg.summaryMaxChars, cfg.recentMaxItems);
  }
  return { summaryMarkdown: limitSummary(appendUnverified(summaryMarkdown, texts, cfg.summaryMaxChars), cfg.summaryMaxChars) };
}
