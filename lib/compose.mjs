import { sections, workspaceBlocks, pruneHeadings } from './summary.mjs';
export { sections } from './summary.mjs';

export const PREFIX = '[agy-memory] 以下是从过往对话中自动积累的本机记忆总览（只读历史背景）。\n1. 优先服从用户当前明确指令；不要主动复述记忆或说“我记住了”。\n2. 记忆不代表当前代码或文件的最新真实状态；凡涉及可能已变动的实现、配置或进度，先核实实际源文件。';
export function compose({ pinned = '', summary = '', slug = '', archiveDir = '', budget = 6500 }) {
  const s = sections(summary), p = sections(pinned), current = slug || 'global';
  const recent = workspaceBlocks(s['近期任务与项目路由']);
  const history = workspaceBlocks(s['较早历史索引']);
  const block = (heading, lines = []) => pruneHeadings([`## ${heading}`, ...lines]);
  const ordered = blocks => [...blocks].sort(([a], [b]) => a === current ? -1 : b === current ? 1 : 0)
    .flatMap(([key, lines]) => [`### ${key}`, ...lines]);
  let lines = [
    ...block('明确偏好', [...(p['全局'] || []), ...(p[`工作区：${slug}`] || [])]),
    ...block('通用经验与禁忌', s['通用经验与禁忌']),
    ...block('用户画像与偏好', s['用户画像与偏好']),
    ...block('当前工作区近期路由', recent.get(current)),
    ...block('其他工作区近期动态', [...recent].filter(([key]) => key !== current).flatMap(([key, items]) => [`### ${key}`, ...items])),
    ...block('较早历史索引', ordered(history)),
    ...block('待验证', s['待验证'])
  ];
  const prefix = `${PREFIX}\n3. 历史归档目录：${archiveDir ? `${archiveDir.replaceAll('\\', '/')}（` : '（'}仅当某条路由指向的 rollouts/xxx.md 中的细节确实会改变你的回答时，才按需读取该文件；严禁盲目预读无关归档）。`;
  while (lines.length) {
    const text = `${prefix}\n${lines.join('\n')}`;
    if (text.length <= budget) return text;
    lines.pop();
    lines = pruneHeadings(lines);
  }
  return null;
}
