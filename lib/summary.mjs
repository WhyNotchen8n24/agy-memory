export const SUMMARY_HEADINGS = ['用户画像与偏好', '通用经验与禁忌', '近期任务与项目路由', '较早历史索引', '待验证'];
export const emptySummary = `# 记忆总览\n${SUMMARY_HEADINGS.map(h => `## ${h}`).join('\n')}\n`;
export const STATUS = { completed: '已完成', in_progress: '进行中', planned: '计划', superseded: '已变更' };

export function sections(markdown = '') {
  const result = {};
  let heading = '';
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith('## ')) { heading = line.slice(3); result[heading] = []; }
    else if (heading && line) result[heading].push(line);
  }
  return result;
}
export function workspaceBlocks(lines = []) {
  const blocks = new Map();
  let slug;
  for (const line of lines) {
    if (line.startsWith('### ')) { slug = line.slice(4); if (!blocks.has(slug)) blocks.set(slug, []); }
    else if (slug) blocks.get(slug).push(line);
  }
  return blocks;
}
export function pruneHeadings(lines) {
  return lines.filter((line, index) => {
    if (!line.startsWith('#')) return !!line;
    const level = line.match(/^#+/)[0].length;
    for (let i = index + 1; i < lines.length; i++) {
      if (lines[i].startsWith('- ')) return true;
      if (lines[i].startsWith('#') && lines[i].match(/^#+/)[0].length <= level) break;
    }
    return false;
  });
}
export function renderSummary(parts) {
  return `# 记忆总览\n${SUMMARY_HEADINGS.map(h => `## ${h}\n${pruneHeadings(parts[h] || []).join('\n')}`).join('\n').trimEnd()}\n`;
}
export function limitSummary(markdown, maxChars = Infinity) {
  const parts = sections(markdown);
  parts['待验证'] = (parts['待验证'] || []).filter(l => l.startsWith('- ')).slice(-20);
  let text = renderSummary(parts);
  for (const heading of ['待验证', '较早历史索引', '近期任务与项目路由', '用户画像与偏好', '通用经验与禁忌']) {
    const lines = parts[heading] || [];
    while (text.length > maxChars && lines.some(l => l.startsWith('- '))) {
      const index = heading === '待验证' ? lines.findIndex(l => l.startsWith('- ')) : lines.findLastIndex(l => l.startsWith('- '));
      lines.splice(index, 1);
      text = renderSummary(parts);
    }
  }
  return text;
}
export function insertRecentRoute(markdown, { slug = 'global', date, status = '已完成', summary, rolloutRelPath = '', topic = '' }, maxChars = Infinity, recentDates = 5) {
  slug ||= 'global';
  const parts = sections(markdown), groups = new Map();
  for (const [key, lines] of workspaceBlocks(parts['近期任务与项目路由'])) {
    const dates = new Map();
    let day;
    for (const line of lines) {
      if (line.startsWith('#### ')) { day = line.slice(5); if (!dates.has(day)) dates.set(day, []); }
      else if (day && line.startsWith('- ')) dates.get(day).push(line);
    }
    groups.set(key, dates);
  }
  if (!groups.has(slug)) groups.set(slug, new Map());
  const dates = groups.get(slug);
  const sameTopic = /^[a-z0-9-]+$/.test(topic)
    ? new RegExp(`rollouts/\\d{8}-\\d{4}-[a-f0-9-]{8}-${topic}(?:-\\d+)?\\.md$`) : null;
  const bullet = `- ${/^\[(?:已完成|进行中|计划|已变更)\]/.test(summary) ? summary : `[${status}] ${summary}`}${rolloutRelPath ? ` | 详见 ${rolloutRelPath}` : ''}`;
  for (const lines of dates.values()) {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i] === bullet || (rolloutRelPath && lines[i].endsWith(` | 详见 ${rolloutRelPath}`)) || sameTopic?.test(lines[i])) lines.splice(i, 1);
    }
  }
  if (!dates.has(date)) dates.set(date, []);
  dates.get(date).unshift(bullet);
  const allDates = [...new Set([...groups.values()].flatMap(days => [...days].filter(([, lines]) => lines.length).map(([day]) => day)))].sort().reverse();
  const keep = new Set(allDates.slice(0, recentDates));
  const history = workspaceBlocks(parts['较早历史索引']);
  const recent = [];
  for (const [key, days] of groups) {
    recent.push(`### ${key}`);
    for (const day of [...days.keys()].sort().reverse()) {
      const lines = days.get(day);
      if (keep.has(day)) recent.push(`#### ${day}`, ...lines);
      else {
        if (!history.has(key)) history.set(key, []);
        for (const line of lines) {
          const older = `- ${day} | ${line.replace(/^- \[(?:已完成|进行中|计划|已变更)\] /, '').replace(' | 详见 rollouts/', ' | rollouts/')}`;
          if (!history.get(key).includes(older)) history.get(key).push(older);
        }
      }
    }
  }
  parts['近期任务与项目路由'] = recent;
  parts['较早历史索引'] = [...history].flatMap(([key, lines]) => [`### ${key}`, ...lines.sort().reverse()]);
  return limitSummary(renderSummary(parts), maxChars);
}
export const referencedRollouts = text => new Set([...text.matchAll(/rollouts\/([a-zA-Z0-9][a-zA-Z0-9._-]*\.md)\b/g)].map(m => m[1]));
