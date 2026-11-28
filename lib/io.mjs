import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function mkdir(dir) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); }
export function read(file, fallback = '') {
  try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return fallback; }
}
export function readJSON(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) ?? fallback; } catch { return fallback; }
}
export function unlink(file) {
  try { fs.unlinkSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export function atomicWrite(file, data) {
  mkdir(path.dirname(file));
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, data, { mode: 0o600, flag: 'wx' });
    for (const delay of [0, 20, 50, 100]) {
      if (delay) wait(delay);
      try { fs.renameSync(temp, file); return; }
      catch (e) { if (!['EPERM', 'EACCES'].includes(e.code)) throw e; }
    }
    fs.copyFileSync(temp, file);
    fs.chmodSync(file, 0o600);
  } finally { unlink(temp); }
}
export function writeJSON(file, value) { atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`); }
export function alive(pid, kill = process.kill) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}
export function liveLock(file) {
  const lock = readJSON(file, null);
  // A just-created exclusive file may not have its JSON yet.
  if (!lock) {
    try { return Date.now() - fs.statSync(file).mtimeMs < 1000; } catch { return false; }
  }
  return alive(lock.pid) && Date.now() - lock.startedAt < 15 * 60_000;
}
export function acquireLock(file) {
  mkdir(path.dirname(file));
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = randomUUID();
    let fd;
    try {
      fd = fs.openSync(file, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now(), token }));
      return token;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (liveLock(file)) return null;
      unlink(file);
    } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return null;
}
export function releaseLock(file, token) {
  if (token && readJSON(file).token === token) unlink(file);
}
export function log(home, event) {
  // Only fixed event codes, never error.message, stdout, prompts or memory.
  if (!/^[a-z_]{1,48}$/.test(event)) return;
  const file = path.join(home, 'logs', 'worker.log');
  mkdir(path.dirname(file));
  try {
    if (fs.statSync(file).size > 1024 * 1024) {
      unlink(`${file}.1`);
      fs.renameSync(file, `${file}.1`);
    }
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  fs.appendFileSync(file, `${new Date().toISOString()} ${event}\n`, { mode: 0o600 });
}
