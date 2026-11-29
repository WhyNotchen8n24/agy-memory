import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { read, atomicWrite, log, mkdir, acquireLock, releaseLock } from './io.mjs';
import { safeText, minimize, isSensitive, forgotten } from './redact.mjs';
import { appendUnverified } from './heuristics.mjs';
import { defaults } from './paths.mjs';
import { SUMMARY_HEADINGS, emptySummary, sections, renderSummary, insertRecentRoute, referencedRollouts, limitSummary } from './summary.mjs';
export { emptySummary, insertRecentRoute } from './summary.mjs';

export function initializeMemory(home, cfg = defaults) {
  for (const [file, text] of Object.entries({ 'VERSION': '0\n', 'pinned.md': '# 明确偏好\n## 全局\n', 'forget.txt': '' })) {
    const target = path.join(home, 'memory', file);
    if (!fs.existsSync(target)) atomicWrite(target, text);
  }
  const target = path.join(home, 'memory', 'memory_summary.md');
  if (fs.existsSync(target)) return;
  const lock = path.join(home, 'state', 'migration.lock'), token = acquireLock(lock);
  if (!token) throw new Error('migration_busy');
  try {
    if (fs.existsSync(target)) return;
    // Also read previously moved files to recover an interrupted migration.
    const sources = new Map();
    for (const base of ['legacy-v0.1', '']) {
      for (const name of ['global.md', 'recent.md']) {
        const source = path.join(home, 'memory', base, name);
        if (fs.existsSync(source)) sources.set(name, source);
      }
      const dir = path.join(home, 'memory', base, 'workspaces');
      if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir).sort().filter(n => /^[a-z0-9-]+\.md$/.test(n))) sources.set(`workspaces/${name}`, path.join(dir, name));
    }
    let summary = emptySummary;
    if (sources.size) {
      const words = forgetWords(home), parts = sections(emptySummary);
      const old = sections(cleanMarkdown(read(sources.get('global.md')), words));
      parts['用户画像与偏好'] = [...new Set(['沟通习惯', '工作习惯', '工具与环境'].flatMap(h => old[h] || []))];
      parts['通用经验与禁忌'] = old['禁忌与纠正'] || [];
      parts['待验证'] = old['待验证'] || [];
      summary = renderSummary(parts);
      const date = new Date().toISOString().slice(0, 10);
      for (const [name, source] of sources) {
        if (!name.startsWith('workspaces/')) continue;
        const slug = path.basename(name, '.md');
        const texts = cleanMarkdown(read(source), words).split('\n').filter(l => l.startsWith('- ')).map(l => l.slice(2));
        if (!texts.length) continue;
        const rel = `rollouts/${date.replaceAll('-', '')}-0000-migrated-${slug}.md`;
        writeRollout({ file: path.join(home, rel), slug, topic: `migrated-${slug}`, createdAt: Date.now(),
          consolidated: true, retryCount: 0, failed: false, backend: 'local', summary: 'v0.1 项目记忆迁移归档',
          items: texts.map(text => ({ text, category: 'task', scope: 'task', status: 'in_progress', confidence: 1 })) });
        // Keep up to 20 entries in the initial route view; all entries remain in the migrated archive.
        for (const text of texts.slice(-20).reverse()) summary = insertRecentRoute(summary, { slug, date, status: '进行中', summary: text }, Infinity, cfg.recentMaxItems);
        const next = sections(summary);
        next['近期任务与项目路由'] = next['近期任务与项目路由'].map(line => line.startsWith('- ') && !line.includes(' | 详见 ') ? `${line} | 详见 ${rel}` : line);
        summary = renderSummary(next);
      }
      for (const line of read(sources.get('recent.md')).split(/\r?\n/)) {
        const match = line.match(/^- \[(\d{4}-\d{2}-\d{2}) \| ([^\]]+)\] (.+)$/);
        if (!match) continue;
        const slug = match[2] === '全局' ? 'global' : match[2];
        const text = safeText(match[3], words);
        if (text && /^(?:global|[a-z0-9-]+)$/.test(slug)) summary = insertRecentRoute(summary, { slug, date: match[1], summary: text }, Infinity, cfg.recentMaxItems);
      }
      mkdir(path.join(home, 'memory', 'legacy-v0.1', 'workspaces'));
      for (const [name, source] of sources) {
        const dest = path.join(home, 'memory', 'legacy-v0.1', name);
        if (source === dest) continue;
        mkdir(path.dirname(dest));
        fs.renameSync(source, dest);
      }
    }
    atomicWrite(target, limitSummary(summary, cfg.summaryMaxChars));
    if (sources.size && gitAvailable(home)) commit(home, 'migrate: v0.1 to v0.2');
  } finally { releaseLock(lock, token); }
}
export const version = home => Number(read(path.join(home, 'memory', 'VERSION'), '0').trim()) || 0;
export const forgetWords = home => read(path.join(home, 'memory', 'forget.txt')).split(/\r?\n/).map(s => safeText(s)).filter(s => s.length >= 2);
export function memoryFiles(home) {
  return ['memory_summary.md', 'pinned.md'];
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
    const added = git(home, ['add', '-A']);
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
export function stripMissingReferences(text, home) {
  const statusMap = { completed: '已完成', in_progress: '进行中', planned: '计划', superseded: '已变更' };
  return text
    .replace(/^- \[(completed|in_progress|planned|superseded)\] /gm, (_, k) => `- [${statusMap[k]}] `)
    .replace(/ \| (?:详见 )?rollouts\/([a-zA-Z0-9][a-zA-Z0-9._-]*\.md)\b/g,
      (suffix, name) => fs.existsSync(path.join(home, 'rollouts', name)) ? suffix : '');
}
export function validateConsolidation(output, input, home, cfg, words = []) {
  if (typeof output?.summaryMarkdown !== 'string') return false;
  const allowed = new Set(['global', ...(input.rollouts || []).map(r => r.slug || 'global'),
    ...[...(input.currentSummary || '').matchAll(/^### ([a-z0-9-]+)$/gm)].map(m => m[1])]);
  const realSlugs = [...allowed].filter(s => s !== 'global').sort((a, b) => b.length - a.length);
  const text = stripMissingReferences(output.summaryMarkdown.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, ''), home)
    .replace(/^### ([a-z0-9-]+)$/gm, (full, candidate) => {
      if (allowed.has(candidate)) return full;
      const base = realSlugs.find(s => candidate.startsWith(`${s}-`));
      return base ? `### ${base}` : full;
    });
  output.summaryMarkdown = text;
  if (text.length > cfg.summaryMaxChars * 1.1 || text.split('\n')[0] !== '# 记忆总览' || minimize(text) !== text || /\[REDACTED/i.test(text) || forgotten(text, words)) return false;
  const lines = text.split('\n');
  if (JSON.stringify(lines.filter(l => l.startsWith('## '))) !== JSON.stringify(SUMMARY_HEADINGS.map(h => `## ${h}`))) return false;
  let section = '', slug = '', date = '', unverified = 0;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    if (line.startsWith('## ')) { section = line.slice(3); slug = ''; date = ''; continue; }
    const routed = ['近期任务与项目路由', '较早历史索引'].includes(section);
    if (line.startsWith('### ')) {
      slug = line.slice(4); date = '';
      if (!routed || !/^(?:global|[a-z0-9-]+)$/.test(slug) || !allowed.has(slug)) return false;
    } else if (line.startsWith('#### ')) {
      if (section !== '近期任务与项目路由' || !slug || !/^#### \d{4}-\d{2}-\d{2}$/.test(line)) return false;
      date = line.slice(5);
    } else {
      if (!line.startsWith('- ') || safeText(line.slice(2), words) !== line.slice(2) || isSensitive(line)) return false;
      if (section === '近期任务与项目路由' && (!slug || !date || !/^- \[(已完成|进行中|计划|已变更)\] .+/.test(line))) return false;
      if (section === '较早历史索引' && (!slug || !/^- \d{4}-\d{2}-\d{2} \| .+/.test(line))) return false;
      if (section === '待验证' && ++unverified > 20) return false;
      for (const name of referencedRollouts(line)) if (!fs.existsSync(path.join(home, 'rollouts', name))) return false;
      if (/rollouts\/\S+/.test(line) && !referencedRollouts(line).size) return false;
    }
  }
  return true;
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
  const current = read(path.join(home, 'memory', 'memory_summary.md'), emptySummary);
  writeMemory(home, 'memory_summary.md', appendUnverified(current, items, cfg.summaryMaxChars));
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
      const byVer = (git(home, ['log', '--all', '--format=%H', '--grep', `^v${target} `]).stdout || '').trim().split('\n')[0];
      revision = byVer || (target.length >= 4 ? target : '');
    }
    if (!revision) throw new Error('revision_missing');
    const files = (git(home, ['ls-tree', '-r', '--name-only', revision]).stdout || '').trim().split('\n').filter(file => /^(?:memory_summary|pinned)\.md$/.test(file));
    if (!files.length) throw new Error('revision_missing');
    const wanted = new Set(files);
    for (const file of memoryFiles(home)) if (!wanted.has(file)) writeMemory(home, file, file === 'memory_summary.md' ? emptySummary : '# 明确偏好\n## 全局\n');
    for (const file of files) {
      const result = git(home, ['show', `${revision}:${file}`]);
      if (result.status !== 0) throw new Error('revision_missing');
      writeMemory(home, file, stripMissingReferences(cleanMarkdown(result.stdout, words), home));
    }
    restored = true;
  } else {
    for (const file of memoryFiles(home)) {
      const backup = path.join(home, 'memory', `${file}.bak`);
      if (fs.existsSync(backup)) { writeMemory(home, file, stripMissingReferences(cleanMarkdown(read(backup), words), home), false); restored = true; }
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
      return [{ ...meta, file, summary, items: texts.map((text, i) => {
        const item = meta.itemsMeta[i];
        // Pending v0.1 archives may still carry the old workspace/category fields.
        const scope = item.scope === 'workspace' ? 'task' : item.scope;
        return { ...item, text, scope, status: item.status || (scope === 'task' ? 'in_progress' : 'habit'),
          category: ({ communication: 'preference', workflow: 'tip', project: 'task' })[item.category] || item.category };
      }) }];
    } catch { return []; }
  }).sort((a, b) => a.createdAt - b.createdAt);
}
export function writeRollout(rollout) {
  const { file, summary, items, ...meta } = rollout;
  meta.itemsMeta = items.map(({ text, ...rest }) => rest);
  atomicWrite(file, `---\n${JSON.stringify(meta)}\n---\n## 摘要\n${summary}\n## 条目\n${items.map(item => `- ${item.text}`).join('\n')}\n`);
}
