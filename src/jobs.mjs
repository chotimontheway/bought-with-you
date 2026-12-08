// Analysis jobs: a short line (MAX_RUNNING at once, QUEUE_MAX waiting), progress fanned out to SSE clients,
// and a result cache (10 minutes for a re-run, results stay readable from disk afterwards).
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { config, dirs } from './config.mjs';
import { safeMessage, nowSec } from './util.mjs';
import { analyze, resultId, AppError, RESULT_VERSION } from './analyze.mjs';
import { cgEvents, usageScope, CgError } from './coingecko.mjs';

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
  if (memory.size > 200) { const oldest = [...memory.entries()].sort((a, b) => a[1].at - b[1].at)[0]; memory.delete(oldest[0]); }
  try { fs.writeFileSync(resultFile(result.id) + '.tmp', JSON.stringify(result)); fs.renameSync(resultFile(result.id) + '.tmp', resultFile(result.id)); } catch (e) { console.error('could not save a result:', e.message); }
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
  jobs.set(id, job);
  waiting.push(job);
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
  try {
    const result = await usageScope.run(usage, () => analyze(job.input, { now: job.now || config.fixedNow || nowSec(), emit }));
    flushDots(job);
    result.id = job.id;
    result.input = { wallet: job.input.wallet, mint: job.input.mint, buyTx: job.input.buyTx, minute: job.input.minute, window: job.input.window, cap: job.input.cap };
    result.usage = { cgCalls: usage.cg, cached: usage.cached, heliusCalls: usage.rpc, jupiterCalls: usage.jup };
    saveResult(result);
    job.status = 'done';
    push(job, 'done', result);
  } catch (e) {
    flushDots(job);
    job.status = 'error';
    job.error = errorBody(e);
    if (!(e instanceof AppError) && !(e instanceof CgError && (e.code === 'budget' || e.code === 'nokey'))) console.error(`[analysis ${job.id}] failed:`, safeMessage(e && e.stack || e));
    push(job, 'error', job.error);
  } finally {
    cgEvents.off('busy', onBusy);
    job.finished = Date.now();
    running--;
    // finished jobs leave memory after 10 minutes; their results stay on disk
    for (const [id, j] of jobs) if (j.finished && Date.now() - j.finished > RESULT_TTL) jobs.delete(id);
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
