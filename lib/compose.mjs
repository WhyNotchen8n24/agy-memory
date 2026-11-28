export const PREFIX = '[agy-memory] 以下是从你与该用户过往对话中自动积累的记忆（只读背景信息）。\n若与用户当前的明确指令冲突，以当前指令为准；不要主动复述这些记忆，除非用户问起。';
export function sections(markdown) {
  const result = {};
  let heading = '';
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith('## ')) { heading = line.slice(3); result[heading] = []; }
    else if (heading && line.startsWith('- ')) result[heading].push(line);
  }
  return result;
}
export function compose({ pinned = '', global = '', project = '', recent = '', slug = '', budget = 6000 }) {
  const g = sections(global), p = sections(pinned);
  const block = (heading, lines = []) => lines.length ? [heading, ...lines] : [];
  const bullets = text => text.split(/\r?\n/).filter(line => line.startsWith('- '));
  const blocks = [
    block('## 明确偏好', [...(p['全局'] || []), ...(p[`工作区：${slug}`] || [])]),
    ...['禁忌与纠正', '沟通习惯', '工作习惯'].map(h => block(`## ${h}`, g[h])),
    block('## 当前项目记忆', bullets(project)),
    block('## 近期跨窗口动态', bullets(recent)),
    ...['工具与环境', '待验证'].map(h => block(`## ${h}`, g[h]))
  ].filter(lines => lines.length);
  if (!blocks.length) return null;
  while (blocks.length) {
    const text = `${PREFIX}\n${blocks.map(lines => lines.join('\n')).join('\n')}`;
    if (text.length <= budget) return text;
    const last = blocks.at(-1);
    last.pop();
    if (last.length <= 1) blocks.pop();
  }
  return null;
}
