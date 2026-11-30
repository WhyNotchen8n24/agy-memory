import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, memHome, init, normalize, normalizedConfig } from '../lib/paths.mjs';
import { mkdir, readJSON, writeJSON, atomicWrite } from '../lib/io.mjs';
import { initializeMemory } from '../lib/store.mjs';
import { readiness } from '../lib/backend.mjs';

const FILES = [
  'plugin.json', 'hooks.json', 'LICENSE', 'README.md',
  'rules/AGENTS.md', 'skills/memory/SKILL.md',
  'schemas/extract.schema.json', 'schemas/consolidate.schema.json',
  'hooks/session-start.mjs', 'hooks/stop.mjs',
  'worker/worker.mjs', 'scripts/memctl.mjs', 'scripts/bench-hooks.mjs', 'scripts/install.mjs',
  'lib/backend.mjs', 'lib/compose.mjs', 'lib/heuristics.mjs', 'lib/hook-util.mjs',
  'lib/io.mjs', 'lib/paths.mjs', 'lib/redact.mjs', 'lib/sensitive-words.mjs',
  'lib/store.mjs', 'lib/summary.mjs', 'lib/transcript.mjs', 'lib/recall.mjs', 'lib/vault.mjs'
];

function pluginDir(env = process.env) {
  return path.resolve(env.AGY_MEMORY_PLUGIN_DIR || path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-memory'));
}

function doctor(target, home) {
  const major = Number(process.versions.node.split('.')[0]);
  const nodeOk = major >= 20;
  const filesOk = FILES.every(rel => fs.existsSync(path.join(target, rel)));
  const manifest = readJSON(path.join(target, 'plugin.json'), null);
  const manifestOk = manifest?.name === 'agy-memory';
  const gitOk = spawnSync('git', ['--version'], { windowsHide: true, timeout: 5000 }).status === 0;
  const cfg = init(home);
  initializeMemory(home, cfg);

  console.log(`[${nodeOk ? 'OK' : 'FAIL'}] Node.js: ${process.version} (要求 >= 20)`);
  console.log(`[${filesOk && manifestOk ? 'OK' : 'FAIL'}] 插件安装目录: ${target}`);
  console.log(`[OK] 记忆数据目录: ${home}`);
  console.log(`[${gitOk ? 'OK' : 'WARN'}] Git: ${gitOk ? '可用（支持完整版本历史与回滚）' : '未检测到（自动使用 .bak 备份兜底）'}`);
  console.log(JSON.stringify(readiness(cfg)));
  console.log('提示: Antigravity 会自动发现并启用 ~/.gemini/config/plugins/agy-memory，新开对话窗口即可生效。');
  console.log('管理入口: 在 Antigravity 对话中打开 [AGY Memory](customization://agy-memory) 可查看状态、开关或卸载。');
  if (!nodeOk || !filesOk || !manifestOk) process.exitCode = 1;
}

const cmd = process.argv[2] || 'install';
const target = pluginDir();
let home = memHome({ ...process.env, AGY_MEMORY_PLUGIN_DIR: target });

function copyData(source, dest, root = true) {
  mkdir(dest);
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (root && entry.name === 'trash') continue;
    const from = path.join(source, entry.name), to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyData(from, to, false);
    else if (root && entry.isFile() && entry.name === 'config.json') writeJSON(to, normalizedConfig(readJSON(from)));
    else if (entry.isFile()) fs.copyFileSync(from, to);
    else throw new Error('数据目录包含链接，请先手动迁移该文件');
  }
}

try {
  if (cmd === 'install') {
    const args = process.argv.slice(3);
    if (args.length && (args.length !== 2 || args[0] !== '--data-dir' || !args[1] || args[1].startsWith('--'))) throw new Error('用法: install [--data-dir <路径>]');
    if (args.length) {
      const next = path.resolve(args[1]);
      const sameHome = process.platform === 'win32'
        ? normalize(home).toLowerCase() === normalize(next).toLowerCase()
        : normalize(home) === normalize(next);
      if (!sameHome && ['memory/memory_summary.md', 'memory/pinned.md'].some(f => fs.existsSync(path.join(home, f))) && !fs.existsSync(path.join(next, 'memory', 'memory_summary.md'))) {
        const relative = path.relative(normalize(home), normalize(next));
        if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) throw new Error('新数据目录不能放在旧数据目录内部');
        copyData(home, next);
        console.log('旧数据已逐文件复制，旧目录全部保留，请核对新目录后自行清理旧目录。');
      }
      mkdir(target);
      atomicWrite(path.join(target, '.data-dir'), `${next}\n`);
      home = next;
    }
    if (path.resolve(ROOT) !== target) {
      for (const rel of FILES) {
        const dest = path.join(target, rel);
        mkdir(path.dirname(dest));
        fs.copyFileSync(path.join(ROOT, rel), dest);
      }
    }
    console.log('agy-memory 安装完成，环境自检结果：');
    doctor(target, home);
  } else if (cmd === 'doctor') {
    doctor(target, home);
  } else {
    console.error('用法: node scripts/install.mjs [install [--data-dir <路径>]|doctor]');
    process.exitCode = 1;
  }
} catch (error) {
  console.error(/[\u4e00-\u9fff]/u.test(error.message) ? error.message : '安装失败，请检查目录与文件权限');
  process.exitCode = 1;
}
