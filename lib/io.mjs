import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export function streamLines(file, onLine, onEnd) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return false; }
  const buffer = Buffer.alloc(65536), decoder = new StringDecoder('utf8');
  let carry = '', dropping = false, index = 0, first = true;
  const piece = (text, end) => {
    if (!dropping) {
      carry += text;
      if (carry.length > 2_000_000 && !/USER_INPUT|PLANNER_RESPONSE/.test(carry.slice(0, 512))) { carry = ''; dropping = true; }
    }
    if (!end) return true;
    let keepGoing = true;
    if (!dropping) keepGoing = onLine(carry.replace(/\r$/, ''), index) !== false;
    index++; carry = ''; dropping = false;
    return keepGoing;
  };
  try {
    for (;;) {
      const count = fs.readSync(fd, buffer, 0, buffer.length, null);
      const decoded = count ? decoder.write(buffer.subarray(0, count)) : decoder.end();
      const text = first ? decoded.replace(/^\uFEFF/, '') : decoded;
      if (decoded) first = false;
      let start = 0;
      for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', start)) {
        if (!piece(text.slice(start, at), true)) return;
        start = at + 1;
      }
      if (!piece(text.slice(start), false)) return;
      if (!count) break;
    }
    if (carry || dropping) piece('', true);
    onEnd?.(index - 1);
    return true;
  } finally { try { fs.closeSync(fd); } catch {} }
}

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
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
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
    const token = crypto.randomUUID();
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
