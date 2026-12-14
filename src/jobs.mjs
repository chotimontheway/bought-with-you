// Analysis jobs: a short line (MAX_RUNNING at once, QUEUE_MAX waiting), progress fanned out to SSE clients,
// and a result cache (10 minutes for a re-run, results stay readable from disk afterwards).
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { config, dirs } from './config.mjs';
import { safeMessage, nowSec } from './util.mjs';
import { analyze, resultId, AppError, RESULT_VERSION } from './analyze.mjs';
import { cgEvents, usageScope, CgError } from './coingecko.mjs';
import { sharedOn, putResult, fetchResult, putJob, fetchJob, jobAlive, syncUsage } from './shared.mjs';
import { flushUsage } from './util.mjs';
import { waitUntil } from '@vercel/functions';

export const RESULT_TTL = 600e3;
export const BUDGET_MESSAGE = 'Our data budget is used up for now. The examples still work.';
// shown for any failure that is not one of ours; the detail stays in the server log
export const FAILED_MESSAGE = 'Something went wrong reading the data. Please try again.';
// the server runs without a CoinGecko key (right after copying .env.example): only the saved examples work
export const NOKEY_MESSAGE = 'This server has no CoinGecko key set, so only the examples work.';
const jobs = new Map();
const waiting = [];
let running = 0;
const memory = new Map(); // id -> { at, result }

const idOk = id => typeof id === 'string' && /^[0-9a-f]{20}$/.test(id);
const resultFile = id => path.join(dirs.results, id + '.json');

// The examples are read from disk once and kept; they are read again only when a file in the folder changes
// (checked at most every 5 seconds), so a request never parses them all.
let exCache = null;
export function loadExamples() {
  const now = Date.now();
  if (exCache && now - exCache.checked < 5000) return exCache.list;
  let names = [];
  try { names = fs.readdirSync(dirs.examples).filter(f => f.endsWith('.json')).sort(); } catch { names = []; }
  const sig = names.map(f => { try { const st = fs.statSync(path.join(dirs.examples, f)); return `${f}:${st.mtimeMs}:${st.size}`; } catch { return f; } }).join('|');
  if (exCache && exCache.sig === sig) { exCache.checked = now; return exCache.list; }
  const list = names.map(f => {
    try { return JSON.parse(fs.readFileSync(path.join(dirs.examples, f), 'utf8')); } catch { return null; }
  }).filter(e => e && e.result && e.result.id).sort((a, b) => (a.card?.order ?? 99) - (b.card?.order ?? 99));
  exCache = { sig, list, checked: now };
  return list;
}

// The saved example itself (never a later live refresh stored under the same id), or null.
export function getExample(id) {
  if (!idOk(id)) return null;
  const ex = loadExamples().find(e => e.result.id === id);
  return ex ? ex.result : null;
}

// A stored result made by the current code (memory, then disk), else the saved example of that id. A result
// file from an older version is never served: its shape and its numbers may not match this code.
export function getResult(id) {
  if (!idOk(id)) return null;
  const m = memory.get(id);
  if (m && m.result.v === RESULT_VERSION) return m.result;
  try { const r = JSON.parse(fs.readFileSync(resultFile(id), 'utf8')); if (r && r.v === RESULT_VERSION) return r; } catch { /* not on disk */ }
  const ex = loadExamples().find(e => e.result.id === id);
  return ex ? ex.result : null;
}
// a result young enough to answer a new request for the same analysis without running it again
function freshResult(id) {
  const stillOpen = r => !r || r.v !== RESULT_VERSION || (r.window && r.window.open && nowSec() - (r.asOf || 0) > 60);
  const m = memory.get(id);
  if (m && Date.now() - m.at < RESULT_TTL) return stillOpen(m.result) ? null : m.result;
  try {
    const st = fs.statSync(resultFile(id));
    if (Date.now() - st.mtimeMs < RESULT_TTL) { const r = JSON.parse(fs.readFileSync(resultFile(id), 'utf8')); return stillOpen(r) ? null : r; }
  } catch { /* none */ }
  return null;
}
export function saveResult(result) {
  memory.set(result.id, { at: Date.now(), result });
  // serverless: other instances read it from the shared store (the promise is awaited by the job that made it)
  const shared = putResult(result);
  if (memory.size > 200) { const oldest = [...memory.entries()].sort((a, b) => a[1].at - b[1].at)[0]; memory.delete(oldest[0]); }
  try { fs.writeFileSync(resultFile(result.id) + '.tmp', JSON.stringify(result)); fs.renameSync(resultFile(result.id) + '.tmp', resultFile(result.id)); } catch (e) { console.error('could not save a result:', e.message); }
  return shared;
}

// Serverless: a result made on another instance is copied from the shared store into this instance's memory
// and /tmp, so the sync readers above (getResult, storedResult) find it. It keeps its own age (asOf), so it is
// never taken for a fresh run. A miss is remembered for 3 seconds. This holds for the example ids too: a live
// refresh of an example is stored under the example's id, and every instance serves it over the saved snapshot.
// { force: true } reads the store even when this instance has a copy (a newer run may have finished elsewhere);
// a stored copy older than the local one never replaces it.
const misses = new Map();
const localResult = id => {
  const m = memory.get(id);
  if (m && m.result.v === RESULT_VERSION) return m.result;
  try { const r = JSON.parse(fs.readFileSync(resultFile(id), 'utf8')); if (r && r.v === RESULT_VERSION) return r; } catch { /* not here */ }
  return null;
};
export async function warmResult(id, { force = false } = {}) {
  if (!sharedOn() || !idOk(id)) return;
  const local = localResult(id);
  if (!force) {
    if (local) return;
    const miss = misses.get(id);
    if (miss && Date.now() - miss < 3000) return;
  }
  const r = await fetchResult(id);
  if (!r || r.v !== RESULT_VERSION || r.id !== id) { misses.set(id, Date.now()); if (misses.size > 2000) misses.delete(misses.keys().next().value); return; }
  misses.delete(id);
  if (local && (local.asOf || 0) >= (r.asOf || 0)) return;
  const at = (r.asOf || 0) * 1000 || Date.now();
  memory.set(id, { at, result: r });
  try { fs.writeFileSync(resultFile(id), JSON.stringify(r)); fs.utimesSync(resultFile(id), at / 1000, at / 1000); } catch { /* memory is enough */ }
}
// The saved snapshot of an example is what getResult gives for this id (no live refresh of it is held here).
export function isSnapshot(id, r) {
  const ex = getExample(id);
  return !!(ex && r && r.asOf === ex.asOf && !localResult(id));
}
// Serverless: the state of an analysis that runs on another instance: 'running', 'error' (with its error) or null.
export async function remoteJob(id) {
  if (!sharedOn() || !idOk(id)) return null;
  const j = await fetchJob(id);
  if (!j) return null;
  if (j.status === 'running') return jobAlive(j) ? j : null;
  if (j.status === 'error' && Date.now() - (j.at || 0) < RESULT_TTL) return j;
  return null;
}

export const isExample = id => loadExamples().some(e => e.result.id === id);
// The example whose input is this one (wallet, token, minute, window), whatever COHORT_CAP this server runs with.
export function exampleFor(inp) {
  if (inp.buyTx) return null;
  const e = loadExamples().find(x => {
    const i = x.result.input || {};
    return (i.wallet || null) === (inp.wallet || null) && i.mint === inp.mint && i.minute === inp.minute && i.window === inp.window && !i.buyTx;
  });
  return e ? e.result : null;
}
// A stored result that may be served for a new request: examples, and results made by the current code.
// A result whose window had not ended when it ran is served only for a minute; after that it is run again.
export function storedResult(id, now = nowSec()) {
  const r = getResult(id);
  if (!r) return null;
  if (isExample(id)) return r;
  if (r.v !== RESULT_VERSION) return null;
  if (r.window && r.window.open && now - (r.asOf || 0) > 60) return null;
  return r;
}
export const activeJob = id => { const j = jobs.get(id); return j && (j.status === 'queued' || j.status === 'running') ? j : null; };
export const lineState = () => ({ running, waiting: waiting.length });
export const lineFull = () => waiting.length >= config.queueMax && running >= config.maxRunning;

// Starts (or joins) an analysis. Returns { id, done } where done means the cached result is ready.
export function startAnalysis(inp, { now = null } = {}) {
  const id = resultId(inp);
  const cached = freshResult(id);
  if (cached) return { id, done: true, job: null };
  const active = activeJob(id);
  if (active) return { id, done: false, job: active };
  const job = { id, input: inp, now, status: 'queued', log: [], ev: new EventEmitter(), created: Date.now(), dots: [], dotTimer: null };
  job.ev.setMaxListeners(200);
  job.finishedPromise = new Promise(r => { job.resolveFinished = r; });
  jobs.set(id, job);
  waiting.push(job);
  // serverless: the call that started the job stays alive until the job is over (Vercel waitUntil), even after
  // its answer went out; outside Vercel this does nothing
  if (config.serverless) { try { waitUntil(job.finishedPromise); } catch { /* not in a request */ } }
  if (sharedOn()) putJob(id, { status: 'running' });
  pump();
  return { id, done: false, job };
}

function push(job, type, data) {
  const e = { type, data, t: Date.now() };
  job.log.push(e);
  if (job.log.length > 2000) job.log.splice(0, job.log.length - 2000);
  job.ev.emit('event', e);
}
function flushDots(job) {
  if (job.dotTimer) { clearTimeout(job.dotTimer); job.dotTimer = null; }
  if (job.dots.length) { const list = job.dots; job.dots = []; push(job, 'dot', { wallets: list }); }
}

function pump() {
  while (running < config.maxRunning && waiting.length) run(waiting.shift());
}

async function run(job) {
  running++;
  job.status = 'running'; job.started = Date.now();
  let lastBusy = 0;
  const usage = { cg: 0, cached: 0, rpc: 0, jup: 0 };
  // only a 429 met by this analysis's own request (its usage scope) says "CoinGecko is busy" in its progress
  const onBusy = who => { if (who !== usage) return; if (Date.now() - lastBusy > 10e3) { lastBusy = Date.now(); push(job, 'step', { key: 'busy', label: 'CoinGecko is busy, waiting' }); } };
  cgEvents.on('busy', onBusy);
  const emit = (type, data) => {
    if (type === 'dot') { job.dots.push(data); if (!job.dotTimer) job.dotTimer = setTimeout(() => flushDots(job), 250); return; }
    push(job, type, data);
  };
  // serverless: an analysis must end before the function limit, counted from when its call started
  let limitTimer = null;
  const limit = config.serverless ? new Promise((_, rej) => { limitTimer = setTimeout(() => rej(new AppError('too_long', 'This analysis took too long and was stopped. Please try again in a few minutes; the data read so far is cached.', 504)), Math.max(30e3, config.functionMaxSeconds * 1000 - 45e3 - (Date.now() - job.created))); }) : null;
  try {
    const work = usageScope.run(usage, () => analyze(job.input, { now: job.now || config.fixedNow || nowSec(), emit }));
    const result = limit ? await Promise.race([work, limit]) : await work;
    flushDots(job);
    result.id = job.id;
    result.input = { wallet: job.input.wallet, mint: job.input.mint, buyTx: job.input.buyTx, minute: job.input.minute, window: job.input.window, cap: job.input.cap };
    result.usage = { cgCalls: usage.cg, cached: usage.cached, heliusCalls: usage.rpc, jupiterCalls: usage.jup };
    const shared = saveResult(result);
    // serverless: the shared copy is written before anyone is told it is done, so any instance can open it
    if (sharedOn()) { await shared; await putJob(job.id, { status: 'done' }); }
    job.status = 'done';
    push(job, 'done', result);
  } catch (e) {
    flushDots(job);
    job.status = 'error';
    job.error = errorBody(e);
    if (!(e instanceof AppError) && !(e instanceof CgError && (e.code === 'budget' || e.code === 'nokey'))) console.error(`[analysis ${job.id}] failed:`, safeMessage(e && e.stack || e));
    if (sharedOn()) await putJob(job.id, { status: 'error', error: job.error });
    push(job, 'error', job.error);
  } finally {
    if (limitTimer) clearTimeout(limitTimer);
    cgEvents.off('busy', onBusy);
    // serverless: this instance's calls go into the shared counters before the call may end
    if (sharedOn()) await syncUsage(); else if (config.serverless) flushUsage();
    job.finished = Date.now();
    running--;
    // finished jobs leave memory after 10 minutes; their results stay on disk
    for (const [id, j] of jobs) if (j.finished && Date.now() - j.finished > RESULT_TTL) jobs.delete(id);
    job.resolveFinished();
    pump();
  }
}

export function errorBody(e) {
  if (e instanceof AppError) return { error: e.message, code: e.code, status: e.status };
  if (e instanceof CgError && e.code === 'budget') return { error: BUDGET_MESSAGE, code: 'budget', status: 503 };
  if (e instanceof CgError && e.code === 'nokey') return { error: NOKEY_MESSAGE, code: 'nokey', status: 503 };
  if (e instanceof CgError && e.status === 404) return { error: 'CoinGecko does not track this token yet.', code: 'not_tracked', status: 404 };
  return { error: FAILED_MESSAGE, code: 'failed', status: 502 };
}

export const getJob = id => (idOk(id) ? jobs.get(id) || null : null);

// The name, symbol and image of a token from a result this instance already holds (an example, or a result in
// memory), or null. Never reads anything new.
export function knownToken(mint) {
  const pick = r => (r && r.mint === mint && r.token && (r.token.symbol || r.token.name) ? { symbol: r.token.symbol || null, name: r.token.name || null, image: r.token.image || null } : null);
  for (const e of loadExamples()) { const t = pick(e.result); if (t) return t; }
  for (const { result } of memory.values()) { const t = pick(result); if (t) return t; }
  return null;
}
