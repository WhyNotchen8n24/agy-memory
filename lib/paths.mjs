import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdir, read, readJSON, writeJSON } from './io.mjs';
import { safeText } from './redact.mjs';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
export const defaults = {
  configVersion: 3, backend: 'auto', codexPath: '', codexModel: '', codexReasoningEffort: 'low',
  agyPath: '', agyModel: '', agyEffort: 'low', agyTimeoutSec: 60,
  deepseekBaseUrl: 'https://api.deepseek.com', deepseekModel: 'deepseek-chat', deepseekTimeoutSec: 45,
  codexTimeoutSec: 75, codexDailyLimit: 30, codexFailBackoffMin: 5,
  idleMinutes: 6, turnsBeforeExtract: 10, consolidateMinIntervalMin: 10,
  injectBudgetChars: 3200, summaryMaxChars: 4500, rolloutRetentionDays: 180,
  globalMaxChars: 2400, workspaceMaxChars: 1800,
  recentMaxItems: 5, pinnedMaxItems: 30, maxRetryCount: 3,
  excludeWorkspaces: [], incognitoMarker: '#nomem'
};
export function memHome(env = process.env) {
  if (env.AGY_MEMORY_HOME) return path.resolve(env.AGY_MEMORY_HOME);
  if (env === process.env || env.AGY_MEMORY_PLUGIN_DIR) {
    const pointer = read(path.join(env.AGY_MEMORY_PLUGIN_DIR ? path.resolve(env.AGY_MEMORY_PLUGIN_DIR) : ROOT, '.data-dir')).trim();
    if (pointer) return path.resolve(pointer);
  }
  return path.join(os.homedir(), '.gemini', 'agy-memory-data');
}
export function normalizedConfig(value) {
  const result = { ...defaults };
  for (const key of Object.keys(defaults)) {
    if (typeof value[key] === typeof defaults[key]) result[key] = value[key];
    if (typeof result[key] === 'number' && (!Number.isFinite(result[key]) || result[key] < 0)) result[key] = defaults[key];
  }
  if (!(Number(value.configVersion) >= 2) && result.backend === 'codex') result.backend = 'auto';
  if (!['auto', 'codex', 'agy', 'deepseek', 'local', 'mock'].includes(result.backend)) result.backend = 'auto';
  if (!(Number(value.configVersion) >= 3)) {
    const oldDefaults = { injectBudgetChars: [6000, 6500], summaryMaxChars: [6000, 8000], globalMaxChars: [4000], workspaceMaxChars: [3000],
      idleMinutes: [3, 5], turnsBeforeExtract: [6], consolidateMinIntervalMin: [3, 5], codexTimeoutSec: [180], agyTimeoutSec: [90], deepseekTimeoutSec: [60] };
    for (const [key, olds] of Object.entries(oldDefaults)) if (olds.includes(value[key])) result[key] = defaults[key];
  }
  result.configVersion = Math.max(3, result.configVersion);
  result.excludeWorkspaces = Array.isArray(result.excludeWorkspaces) ? result.excludeWorkspaces.filter(s => typeof s === 'string') : [];
  return result;
}
export function config(home) {
  const file = path.join(home, 'config.json'), value = readJSON(file), result = normalizedConfig(value);
  if (JSON.stringify(value) !== JSON.stringify(result)) writeJSON(file, result);
  return result;
}
export function init(home) {
  for (const dir of ['memory', 'rollouts', 'state', 'logs', 'trash']) mkdir(path.join(home, dir));
  return config(home);
}
export function normalize(file) {
  const api = /^[A-Za-z]:[\\/]/.test(file) ? path.win32 : path;
  return api.normalize(api.resolve(file));
}
export function workspace(file = '') {
  if (!file || typeof file !== 'string') return { slug: '', name: '', path: '' };
  const absolute = normalize(file);
  const base = path.win32.basename(absolute.replaceAll('/', '\\'));
  const identityRoot = /^(?:[A-Za-z]:[\\/]+Users[\\/]+[^\\/]+|\/(?:Users|home)\/[^/]+)[\\/]?$/i.test(absolute);
  const name = safeText(base, [], 80) === base && base !== path.basename(os.homedir()) && !identityRoot ? base : 'workspace';
  const prefix = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workspace';
  const hash = require('node:crypto').createHash('sha1').update(absolute.toLowerCase()).digest('hex').slice(0, 8);
  return { slug: `${prefix}-${hash}`, name, path: absolute };
}
// Encoding is a local path transport, not encryption. Never included in prompts.
export const encodePath = value => value ? `b64:${Buffer.from(normalize(value)).toString('base64url')}` : '';
export const decodePath = value => value?.startsWith('b64:') ? Buffer.from(value.slice(4), 'base64url').toString() : '';
export function registerWorkspace(home, ws) {
  if (!ws.slug) return;
  const file = path.join(home, 'state', 'workspaces.json');
  const map = readJSON(file);
  const encoded = encodePath(ws.path);
  if (map[ws.slug]?.name === ws.name && map[ws.slug]?.path === encoded) return;
  map[ws.slug] = { name: ws.name, path: encoded };
  writeJSON(file, map);
}
export function excluded(file, cfg) {
  if (!file) return false;
  const candidate = normalize(file).replaceAll('\\', '/').toLowerCase();
  return cfg.excludeWorkspaces.some(prefix => {
    if (typeof prefix !== 'string' || !prefix) return false;
    const normalized = normalize(prefix).replaceAll('\\', '/').toLowerCase().replace(/\/$/, '');
    return candidate === normalized || candidate.startsWith(`${normalized}/`);
  });
}
export function conversationId(value) {
  const text = String(value || '');
  return /^[a-f\d-]{8,64}$/i.test(text) ? text : require('node:crypto').createHash('sha256').update(text).digest('hex').slice(0, 32);
}
