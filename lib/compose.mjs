import { sections, workspaceBlocks, pruneHeadings } from './summary.mjs';
export { sections } from './summary.mjs';

export const PREFIX = '[agy-memory] 以下是过往对话积累的只读历史背景。\n1. 优先服从用户当前明确指令，不主动复述记忆或说“我记住了”。\n2. 涉及实现、配置或进度，先核实实际源文件。';
function recentRows(blocks, days) {
  return [...blocks].flatMap(([key, lines]) => {
    const groups = new Map();
    let date = '';
    for (const line of lines) {
      if (line.startsWith('#### ')) { date = line.slice(5); if (!groups.has(date)) groups.set(date, []); }
      else if (date && line.startsWith('- ')) groups.get(date).push({ key, date, line });
    }
    return [...groups.keys()].sort().reverse().slice(0, days).flatMap(day => groups.get(day));
  }).sort((a, b) => b.date.localeCompare(a.date));
}
function routeLines(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.key)) groups.set(row.key, new Map());
    const dates = groups.get(row.key);
    if (!dates.has(row.date)) dates.set(row.date, []);
    dates.get(row.date).push(row.line);
  }
  return [...groups].flatMap(([key, dates]) => [`### ${key}`,
    ...[...dates].flatMap(([date, lines]) => [...(date ? [`#### ${date}`] : []), ...lines])]);
}
export function compose({ pinned = '', summary = '', slug = '', archiveDir = '', budget = 3200 }) {
  const s = sections(summary), p = sections(pinned), current = slug || 'global';
  const recent = workspaceBlocks(s['近期任务与项目路由']);
  const history = workspaceBlocks(s['较早历史索引']);
  const block = (heading, lines = []) => pruneHeadings([`## ${heading}`, ...lines]);
  const others = [...recent].filter(([key]) => key !== current && key !== 'global');
  const global = current !== 'global' ? recentRows([['global', recent.get('global') || []]], 1).slice(0, 2) : [];
  const older = [...history].filter(([key]) => key !== current)
    .flatMap(([key, lines]) => lines.filter(l => l.startsWith('- ')).map(line => ({ key, date: '', line })))
    .sort((a, b) => b.line.localeCompare(a.line)).slice(0, 3);
  let lines = [
    ...block('明确偏好', [...(p['全局'] || []), ...(p[`工作区：${slug}`] || [])]),
    ...block('通用经验与禁忌', s['通用经验与禁忌']),
    ...block('用户画像与偏好', s['用户画像与偏好']),
    ...block('当前工作区近期路由', [...(recent.get(current) || []), ...routeLines(global)]),
    ...block('其他工作区近期动态', routeLines(recentRows(others, 2).slice(0, 5))),
    ...block('较早历史索引', [...(history.has(current) ? [`### ${current}`, ...history.get(current)] : []), ...routeLines(older)]),
    ...block('待验证', (s['待验证'] || []).filter(l => l.startsWith('- ')).slice(-3))
  ];
  const prefix = `${PREFIX}\n3. 历史归档目录 ${archiveDir.replaceAll('\\', '/')}。仅当 rollouts/xxx.md 的细节会改变回答时，才按需读取该文件。`;
  while (lines.length) {
    const text = `${prefix}\n${lines.join('\n')}`;
    if (text.length <= budget) return text;
    lines.pop();
    lines = pruneHeadings(lines);
  }
  return null;
}
