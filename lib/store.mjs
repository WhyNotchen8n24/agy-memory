import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { read, atomicWrite, log } from './io.mjs';
import { safeText, minimize, isSensitive, forgotten } from './redact.mjs';
import { appendUnverified } from './heuristics.mjs';

export const GLOBAL_HEADINGS = ['沟通习惯', '工作习惯', '工具与环境', '禁忌与纠正', '待验证'];
export const PROJECT_HEADINGS = ['项目概况', '约定与命令', '已知坑'];
export const emptyGlobal = `# 全局记忆\n${GLOBAL_HEADINGS.map(h => `## ${h}`).join('\n')}\n`;
export const emptyProject = slug => `# 项目记忆：${slug}\n${PROJECT_HEADINGS.map(h => `## ${h}`).join('\n')}\n`;
export function initializeMemory(home) {
  for (const [file, text] of Object.entries({ 'VERSION': '0\n', 'global.md': emptyGlobal, 'pinned.md': '# 明确偏好\n## 全局\n', 'recent.md': '# 近期跨窗口动态\n', 'forget.txt': '' })) {
    const target = path.join(home, 'memory', file);
    if (!fs.existsSync(target)) atomicWrite(target, text);
  }
}
export const version = home => Number(read(path.join(home, 'memory', 'VERSION'), '0').trim()) || 0;
export const forgetWords = home => read(path.join(home, 'memory', 'forget.txt')).split(/\r?\n/).map(s => safeText(s)).filter(s => s.length >= 2);
export function memoryFiles(home) {
  const base = path.join(home, 'memory');
  let projects = [];
  try { projects = fs.readdirSync(path.join(base, 'workspaces')).filter(f => /^[a-z0-9-]+\.md$/.test(f)).map(f => `workspaces/${f}`); } catch {}
  return ['global.md', 'pinned.md', 'recent.md', ...projects];
}
function git(home, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'agy-memory', GIT_AUTHOR_EMAIL: 'agy-memory@local', GIT_COMMITTER_NAME: 'agy-memory', GIT_COMMITTER_EMAIL: 'agy-memory@local' });
  const mask = process.umask(0o077);
  try {
    return spawnSync('git', ['-c', 'user.name=agy-memory', '-c', 'user.email=agy-memory@local',
      '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: path.join(home, 'memory'), env, encoding: 'utf8', windowsHide: true, timeout: 10_000, maxBuffer: 4_000_000 });
  } finally { process.umask(mask); }
}
export const gitAvailable = home => git(home, ['--version']).status === 0;
export function writeMemory(home, name, text, hasGit = gitAvailable(home)) {
  const file = path.join(home, 'memory', name);
  if (!hasGit && fs.existsSync(file)) atomicWrite(`${file}.bak`, read(file));
  atomicWrite(file, text);
}
export function commit(home, message) {
  const next = version(home) + 1;
  atomicWrite(path.join(home, 'memory', 'VERSION'), `${next}\n`);
  if (gitAvailable(home)) {
    if (!fs.existsSync(path.join(home, 'memory', '.git'))) git(home, ['init', '--template=', '-b', 'main']);
    const added = git(home, ['add', '--', 'VERSION', 'global.md', 'pinned.md', 'recent.md', 'forget.txt', 'workspaces']);
    if (added.status !== 0 || git(home, ['commit', '--no-gpg-sign', '-m', `v${next} ${message}`]).status !== 0) log(home, 'git_commit_failed');
  }
  return next;
}
export function pin(home, text, cfg, slug = '') {
  text = safeText(text, forgetWords(home), 120);
  if (!text) return false;
  const file = path.join(home, 'memory', 'pinned.md');
  let old = read(file, '# 明确偏好\n## 全局\n');
  const key = value => value.replace(/\s/g, '').toLowerCase();
  if (old.split('\n').some(line => line.startsWith('- ') && key(line.slice(2)) === key(text))) return false;
  const heading = slug ? `## 工作区：${slug}` : '## 全局';
  if (!old.includes(heading)) old += `${heading}\n`;
  const lines = old.trimEnd().split('\n');
  const at = lines.indexOf(heading);
  let end = lines.findIndex((line, i) => i > at && line.startsWith('## '));
  if (end < 0) end = lines.length;
  lines.splice(end, 0, `- ${text}`);
  while (lines.filter(line => line.startsWith('- ')).length > cfg.pinnedMaxItems) lines.splice(lines.findIndex(line => line.startsWith('- ')), 1);
  writeMemory(home, 'pinned.md', `${lines.join('\n')}\n`);
  commit(home, 'pin');
  return true;
}
export function validateConsolidation(output, input, cfg, words) {
  const normalizeLines = text => String(text ?? '').replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '');
  const validate = (rawText, title, headings, max) => {
    const text = normalizeLines(rawText);
    if (text.length > max * 1.1 || !text.startsWith(title) || minimize(text) !== text || /\[REDACTED/i.test(text) || forgotten(text, words)) return false;
    const actual = text.split('\n').filter(line => line.startsWith('## '));
    if (JSON.stringify(actual) !== JSON.stringify(headings.map(h => `## ${h}`))) return false;
    return text.split('\n').every((line, i) => !line || i === 0 || line.startsWith('## ') || (line.startsWith('- ') && safeText(line.slice(2), words) === line.slice(2) && !isSensitive(line)));
  };
  output.global = normalizeLines(output.global);
  if (!validate(output.global, '# 全局记忆', GLOBAL_HEADINGS, cfg.globalMaxChars)) return false;
  const expected = new Set(input.workspaces.map(ws => ws.slug)), seen = new Set();
  for (const ws of output.workspaces) {
    ws.content = normalizeLines(ws.content);
    if (!expected.has(ws.slug) || seen.has(ws.slug) || !validate(ws.content, '# 项目记忆：', PROJECT_HEADINGS, cfg.workspaceMaxChars)) return false;
    seen.add(ws.slug);
  }
  return seen.size === expected.size;
}
export function cleanMarkdown(text, words) {
  return text.split(/\r?\n/).flatMap(line => {
    if (!line) return [''];
    if (line.startsWith('- ')) return safeText(line.slice(2), words) === line.slice(2) ? [line] : [];
    if (line.startsWith('#')) { const clean = safeText(line, words); return clean ? [clean] : []; }
    return [];
  }).join('\n');
}
export function importLines(home, text, cfg) {
  const words = forgetWords(home);
  const items = text.split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#')).map(line => safeText(line.replace(/^\s*-\s*/, ''), words, 120)).filter(Boolean);
  const current = read(path.join(home, 'memory', 'global.md'), emptyGlobal);
  writeMemory(home, 'global.md', appendUnverified(current, items, cfg.globalMaxChars));
  commit(home, 'import');
}
export function history(home) { return git(home, ['log', '-20', '--format=%h %s']).stdout || ''; }
export function rollback(home, target) {
  const words = forgetWords(home);
  let restored = false;
  if (gitAvailable(home)) {
    if (!/^(?:[a-f0-9]{4,40}|\d+)$/i.test(target || '')) throw new Error('invalid_revision');
    let revision = target;
    if (/^\d+$/.test(target)) {
      revision = (git(home, ['log', '--all', '--format=%H', '--grep', `^v${target} `]).stdout || '').trim().split('\n')[0];
    }
    if (!revision) throw new Error('revision_missing');
    const files = (git(home, ['ls-tree', '-r', '--name-only', revision]).stdout || '').trim().split('\n').filter(file => /^(?:global|pinned|recent)\.md$|^workspaces\/[a-z0-9-]+\.md$/.test(file));
    if (!files.length) throw new Error('revision_missing');
    const wanted = new Set(files);
    for (const file of memoryFiles(home)) if (!wanted.has(file)) writeMemory(home, file, emptyProject(path.basename(file, '.md')));
    for (const file of files) {
      const result = git(home, ['show', `${revision}:${file}`]);
      if (result.status !== 0) throw new Error('revision_missing');
      writeMemory(home, file, cleanMarkdown(result.stdout, words));
    }
    restored = true;
  } else {
    for (const file of memoryFiles(home)) {
      const backup = path.join(home, 'memory', `${file}.bak`);
      if (fs.existsSync(backup)) { writeMemory(home, file, cleanMarkdown(read(backup), words), false); restored = true; }
    }
  }
  if (!restored) throw new Error('backup_missing');
  commit(home, 'rollback');
}
export function listRollouts(home) {
  let files;
  try { files = fs.readdirSync(path.join(home, 'rollouts')).filter(file => file.endsWith('.md')); } catch { return []; }
  return files.flatMap(name => {
    const file = path.join(home, 'rollouts', name);
    try {
      const text = read(file), [header, body] = text.slice(4).split('\n---\n');
      const meta = JSON.parse(header);
      const summary = (body.split('\n## 条目\n')[0] || '').replace(/^## 摘要\n/, '').trim();
      const texts = body.split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(2));
      return [{ ...meta, file, summary, items: texts.map((text, i) => ({ ...meta.itemsMeta[i], text })) }];
    } catch { return []; }
  }).sort((a, b) => a.createdAt - b.createdAt);
}
export function writeRollout(rollout) {
  const { file, summary, items, ...meta } = rollout;
  meta.itemsMeta = items.map(({ text, ...rest }) => rest);
  atomicWrite(file, `---\n${JSON.stringify(meta)}\n---\n## 摘要\n${summary}\n## 条目\n${items.map(item => `- ${item.text}`).join('\n')}\n`);
}
export function refreshRecent(home, cfg) {
  const words = forgetWords(home);
  const rolls = listRollouts(home).filter(r => !r.failed && Date.now() - r.createdAt <= 30 * 86400_000 && safeText(r.summary, words, 120));
  const lines = rolls.slice(-cfg.recentMaxItems || rolls.length).map(r => `- [${new Date(r.createdAt).toISOString().slice(0, 10)} | ${r.slug || '全局'}] ${safeText(r.summary, words, 120)}`);
  writeMemory(home, 'recent.md', `# 近期跨窗口动态\n${cfg.recentMaxItems ? lines.join('\n') : ''}\n`);
}
