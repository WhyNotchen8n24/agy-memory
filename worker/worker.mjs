import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { memHome, init, workspace, decodePath, registerWorkspace, excluded } from '../lib/paths.mjs';
import { read, readJSON, writeJSON, unlink, acquireLock, releaseLock, log } from '../lib/io.mjs';
import { readTranscript, outboundTranscript } from '../lib/transcript.mjs';
import { preference } from '../lib/heuristics.mjs';
import { backend, updateBackendState } from '../lib/backend.mjs';
import { safeText, isSensitive, forgotten, minimize } from '../lib/redact.mjs';
import { initializeMemory, emptySummary, forgetWords, pin, commit, cleanMarkdown,
  listRollouts, writeRollout, validateConsolidation, writeMemory } from '../lib/store.mjs';
import { insertRecentRoute, referencedRollouts, limitSummary } from '../lib/summary.mjs';
import { updateCatalog } from '../lib/recall.mjs';

const catalogEntry = conv => ({ transcriptPath: conv.transcriptPath, slug: conv.slug, ts: conv.lastStopTs,
  size: conv.processedSize ?? -1, incognito: !!conv.incognito });
function syncCatalog(home, entries) { try { updateCatalog(home, entries); } catch {} }

function drainQueue(home, convs, cfg) {
  const state = path.join(home, 'state');
  const queue = path.join(state, 'queue.jsonl');
  const consume = path.join(state, `queue-${randomUUID()}.consuming`);
  try { fs.renameSync(queue, consume); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const files = fs.readdirSync(state).filter(name => /^queue-[\w-]+\.consuming$/.test(name));
  for (const name of files) {
    const file = path.join(state, name);
    if (!fs.existsSync(path.join(state, 'paused'))) {
      const catalog = {};
      for (const line of read(file).split('\n')) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (!/^[a-f\d-]{8,64}$/i.test(event.conversationId || '') || typeof event.transcriptPath !== 'string') continue;
        const ws = workspace(decodePath(event.workspace));
        if (excluded(ws.path, cfg)) continue;
        registerWorkspace(home, ws);
        const old = convs[event.conversationId] || { processedStepIdx: -1, retryCount: 0 };
        convs[event.conversationId] = { ...old, transcriptPath: event.transcriptPath, slug: ws.slug,
          lastStopTs: Math.max(old.lastStopTs || 0, Number(event.ts) || 0),
          incognito: !!old.incognito || !!event.incognito,
          processedSize: undefined,
          explicitPending: event.terminationReason !== 'USER_CANCELED' && (!!old.explicitPending || !!event.explicit) };
        catalog[event.conversationId] = catalogEntry(convs[event.conversationId]);
      }
      // Commit the index before removing a consumed event file (crash replay is idempotent).
      writeJSON(path.join(state, 'convs.json'), convs);
      if (Object.keys(catalog).length) syncCatalog(home, catalog);
    }
    unlink(file);
  }
}
function isVerbatim(text, transcript) {
  // Reject long verbatim copies of user lines while allowing concise habit phrases.
  return transcript.entries.some(entry => entry.type === 'USER_INPUT' && entry.content.split(/\r?\n/).some(line => line.trim().length >= 16 && text.includes(line.trim())));
}
export async function runWorker({ home = memHome(), force = false } = {}) {
  const cfg = init(home), state = path.join(home, 'state'), lock = path.join(state, 'worker.lock');
  const token = acquireLock(lock);
  if (!token) return false;
  const started = Date.now(), deadline = started + 12 * 60_000;
  const inspected = new Map();
  function runBackend(kind, input, transcript) {
    const remainSec = Math.max(5, (deadline - Date.now()) / 1000);
    return backend(kind, input, home, { ...cfg, codexTimeoutSec: Math.min(cfg.codexTimeoutSec, remainSec),
      agyTimeoutSec: Math.min(cfg.agyTimeoutSec, remainSec), deepseekTimeoutSec: Math.min(cfg.deepseekTimeoutSec, remainSec) }, transcript, { deadline });
  }
  try {
    try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
    initializeMemory(home, cfg);
    let convs = readJSON(path.join(state, 'convs.json'));
    for (;;) {
      drainQueue(home, convs, cfg);
      if (fs.existsSync(path.join(state, 'paused'))) return true;
      let nextDue = Infinity, remaining = false;
      const words = forgetWords(home);
      const catalog = readJSON(path.join(state, 'catalog.json'));
      const workspaces = readJSON(path.join(state, 'workspaces.json'));
      for (const [id, conv] of Object.entries(convs)) {
        if (catalog[id]?.incognito) conv.incognito = true;
        if (Date.now() >= deadline) { remaining = true; break; }
        if (excluded(decodePath(workspaces[conv.slug]?.path), cfg)) { conv.explicitPending = false; continue; }
        const tfPath = decodePath(conv.transcriptPath);
        let tfSize = -1;
        try { tfSize = fs.statSync(tfPath).size; } catch {}
        if (!conv.explicitPending && (tfSize < 0 || (conv.processedSize !== undefined && tfSize === conv.processedSize))) continue;
        const due = conv.lastStopTs + cfg.idleMinutes * 60_000, cached = inspected.get(id);
        if (!conv.explicitPending && !force && Date.now() < due && cached?.path === tfPath && cached.size === tfSize
          && !cached.incognito && cached.userCount > 0 && cached.userCount < cfg.turnsBeforeExtract) {
          remaining = true; nextDue = Math.min(nextDue, due); continue;
        }
        const transcript = readTranscript(tfPath, conv.processedStepIdx, cfg.incognitoMarker);
        inspected.set(id, { path: tfPath, size: tfSize, incognito: transcript.incognito,
          lastStepIdx: transcript.lastStepIdx, userCount: transcript.users.length });
        if (transcript.incognito) { conv.incognito = true; syncCatalog(home, { [id]: catalogEntry(conv) }); }
        if (conv.incognito) { conv.explicitPending = false; conv.processedStepIdx = transcript.lastStepIdx; conv.processedSize = tfSize; continue; }
        if (conv.explicitPending) {
          const text = preference(transcript.latestUser, words);
          const pinSlug = /(?:这个项目|当前项目|本项目|本仓库|\bthis\s+(?:project|repo|workspace)\b)/iu.test(transcript.latestUser) ? conv.slug : '';
          if (text) pin(home, text, cfg, pinSlug);
          conv.explicitPending = false;
        }
        if (transcript.missing || conv.retryCount >= cfg.maxRetryCount) continue;
        if (transcript.lastStepIdx <= conv.processedStepIdx || !transcript.users.length) {
          conv.processedStepIdx = transcript.lastStepIdx; conv.processedSize = tfSize; continue;
        }
        if (!force && Date.now() < due && transcript.users.length < cfg.turnsBeforeExtract) {
          remaining = true; nextDue = Math.min(nextDue, due); continue;
        }
        try {
          const result = await runBackend('extract', { slug: conv.slug, transcript: outboundTranscript(transcript), forget: words }, transcript);
          if (fs.existsSync(path.join(state, 'paused'))) return true;
          if (readTranscript(decodePath(conv.transcriptPath), -1, cfg.incognitoMarker).incognito) {
            conv.incognito = true; syncCatalog(home, { [id]: catalogEntry(conv) });
            conv.processedStepIdx = transcript.lastStepIdx; continue;
          }
          if (!result.value.skip) {
            const summary = safeText(result.value.summary, words, 120);
            const items = result.value.items.flatMap(item => {
              const text = safeText(item.text, words, 120);
              return text && !isVerbatim(text, transcript) ? [{ ...item, text }] : [];
            });
            if (summary || items.length) {
              const topic = String(result.value.topic || '');
              const topicSlug = !isSensitive(topic) && !forgotten(topic, words) && minimize(topic) === topic
                ? topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'session' : 'session';
              const date = new Date().toISOString().replace(/[-:]/g, '');
              const name = `${date.slice(0, 8)}-${date.slice(9, 13)}-${id.slice(0, 8)}-${topicSlug}.md`;
              let file = path.join(home, 'rollouts', name);
              if (fs.existsSync(file)) file = file.replace(/\.md$/, `-${transcript.lastStepIdx}.md`);
              writeRollout({ file, conversationId: id, slug: conv.slug, topic: topicSlug, createdAt: Date.now(),
                stepRange: [conv.processedStepIdx + 1, transcript.lastStepIdx], backend: result.backend,
                consolidated: false, retryCount: 0, failed: false,
                summary: summary && !isVerbatim(summary, transcript) ? summary : '', items });
            }
          }
          conv.processedStepIdx = transcript.lastStepIdx;
          conv.processedSize = tfSize;
          conv.retryCount = 0;
          log(home, 'extracted');
        } catch {
          conv.retryCount++;
          remaining ||= conv.retryCount < cfg.maxRetryCount;
          nextDue = Math.min(nextDue, Date.now() + 50);
          log(home, 'extract_rejected');
        }
        writeJSON(path.join(state, 'convs.json'), convs);
      }
      writeJSON(path.join(state, 'convs.json'), convs);
      const rolls = listRollouts(home).filter(r => !r.consolidated && !r.failed);
      const summaryOnly = rolls.filter(r => !r.items.length);
      if (summaryOnly.length) {
        let summary = read(path.join(home, 'memory', 'memory_summary.md'), emptySummary);
        for (const roll of summaryOnly) {
          const text = safeText(roll.summary, words, 120);
          if (text) summary = insertRecentRoute(summary, { slug: roll.slug || 'global', date: new Date(roll.createdAt).toISOString().slice(0, 10),
            status: '已完成', summary: text, rolloutRelPath: `rollouts/${path.basename(roll.file)}` }, cfg.summaryMaxChars, cfg.recentMaxItems);
        }
        writeMemory(home, 'memory_summary.md', summary);
        commit(home, `summary: ${summaryOnly.length} rollouts`);
        for (const roll of summaryOnly) { roll.consolidated = true; writeRollout(roll); }
      }
      const pending = rolls.filter(r => r.items.length && r.retryCount < cfg.maxRetryCount);
      const infoFile = path.join(state, 'backend.json');
      const backendState = readJSON(infoFile);
      const mergeDue = (backendState.lastConsolidateTs || 0) + cfg.consolidateMinIntervalMin * 60_000;
      if (pending.length && Date.now() < deadline) {
        if (force || pending.length >= 3 || Date.now() >= mergeDue) {
          try {
            const input = {
              today: new Date().toISOString().slice(0, 10),
              currentSummary: cleanMarkdown(read(path.join(home, 'memory', 'memory_summary.md'), emptySummary), words),
              pinned: cleanMarkdown(read(path.join(home, 'memory', 'pinned.md')), words), forget: words,
              rollouts: pending.map(r => ({ file: `rollouts/${path.basename(r.file)}`, date: new Date(r.createdAt).toISOString().slice(0, 10),
                slug: r.slug || 'global', topic: r.topic || 'session', summary: safeText(r.summary, words, 120),
                items: r.items.filter(item => safeText(item.text, words) === item.text) }))
            };
            const result = await runBackend('consolidate', input);
            if (fs.existsSync(path.join(state, 'paused'))) return true;
            if (!validateConsolidation(result.value, input, home, cfg, words)) throw new Error('merge_invalid');
            writeMemory(home, 'memory_summary.md', limitSummary(result.value.summaryMarkdown, cfg.summaryMaxChars));
            commit(home, `consolidate: ${pending.length} rollouts`);
            for (const roll of pending) { roll.consolidated = true; writeRollout(roll); }
            updateBackendState(home, state => { state.lastConsolidateTs = Date.now(); });
            log(home, 'consolidated');
          } catch {
            for (const roll of pending) { roll.retryCount++; roll.failed = roll.retryCount >= cfg.maxRetryCount; writeRollout(roll); }
            remaining ||= pending.some(r => !r.failed);
            nextDue = Math.min(nextDue, Date.now() + 50);
            log(home, 'consolidate_rejected');
          }
        } else { remaining = true; nextDue = Math.min(nextDue, mergeDue); }
      }
      let queued = false;
      try { queued = fs.statSync(path.join(state, 'queue.jsonl')).size > 0; } catch {}
      if (queued && Date.now() < deadline) continue;
      if (!remaining && !queued) {
        let pruned = false;
        const archived = {};
        for (const [id, conv] of Object.entries(convs)) {
          if (Date.now() - (conv.lastStopTs || 0) > 60 * 86400_000) { archived[id] = catalogEntry(conv); delete convs[id]; pruned = true; }
        }
        if (pruned) { syncCatalog(home, archived); writeJSON(path.join(state, 'convs.json'), convs); }
        unlink(path.join(state, 'pending'));
        const referenced = referencedRollouts(read(path.join(home, 'memory', 'memory_summary.md')));
        for (const roll of listRollouts(home)) {
          if (!referenced.has(path.basename(roll.file)) && Date.now() - roll.createdAt > cfg.rolloutRetentionDays * 86400_000) unlink(roll.file);
        }
        return true;
      }
      fs.writeFileSync(path.join(state, 'pending'), '', { mode: 0o600 });
      if (Date.now() - started >= 10 * 60_000 || Date.now() >= deadline) return true;
      await sleep(Math.max(10, Math.min(5_000, nextDue - Date.now(), deadline - Date.now())));
    }
  } catch {
    try { fs.writeFileSync(path.join(state, 'pending'), '', { mode: 0o600 }); log(home, 'worker_failed'); } catch {}
    return false;
  }
  finally {
    releaseLock(lock, token);
    // Close the race where Stop appended just before this worker released its lock.
    try {
      if (fs.statSync(path.join(state, 'queue.jsonl')).size > 0) {
        const { startWorker } = await import('../lib/hook-util.mjs');
        startWorker(home);
      }
    } catch {}
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runWorker({ force: process.argv.includes('--force') }).catch(() => {});
}
