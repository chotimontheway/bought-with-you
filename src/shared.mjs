// State shared by every server instance when the app runs as serverless functions (Vercel): the CoinGecko
// usage counters (so the daily, monthly and lifetime caps hold across instances), the rate limit windows that
// guard CoinGecko spending, finished results (so a link, a share card or a Blink opens on any instance) and a
// marker for each running analysis (so another instance waits for it instead of paying for it twice).
//
// The store is a private Vercel Blob store (BLOB_STORE_ID with the OIDC token Vercel gives every function, or
// BLOB_READ_WRITE_TOKEN). Reads bypass the CDN cache, and counters are changed with conditional writes (ETag
// match), so two instances never overwrite each other's counts. Tests use a folder instead (BWY_SHARED_DIR).
// When neither is set (a normal single process install) nothing here is used and the local files rule.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.mjs';
import { sleep, useRemoteUsage } from './util.mjs';

export class Conflict extends Error { constructor() { super('changed by another instance'); this.code = 'conflict'; } }

// A folder that acts like the blob store, for tests: several processes on one machine share it. The ETag is a
// hash of the content, and a conditional write checks it (not atomic like the real store, enough for tests).
export function dirBackend(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = p => path.join(dir, p.replace(/[^a-zA-Z0-9._-]/g, '_'));
  const tag = s => crypto.createHash('sha1').update(s).digest('hex');
  return {
    kind: 'dir',
    async get(p) {
      let s;
      try { s = fs.readFileSync(file(p), 'utf8'); } catch { return null; }
      return { value: JSON.parse(s), etag: tag(s) };
    },
    async put(p, value, { ifMatch = null, create = false } = {}) {
      const s = JSON.stringify(value);
      let cur = null;
      try { cur = fs.readFileSync(file(p), 'utf8'); } catch { cur = null; }
      if (create && cur != null) throw new Conflict();
      if (ifMatch && (cur == null || tag(cur) !== ifMatch)) throw new Conflict();
      fs.writeFileSync(file(p) + '.tmp', s); fs.renameSync(file(p) + '.tmp', file(p));
    },
  };
}

// The private Vercel Blob store. The SDK is loaded only when this backend is used.
export function blobBackend() {
  let sdk = null;
  const load = async () => (sdk ||= await import('@vercel/blob'));
  return {
    kind: 'blob',
    async get(p) {
      const { get } = await load();
      const r = await get(p, { access: 'private', useCache: false });
      if (!r || r.statusCode !== 200 || !r.stream) return null;
      const text = await new Response(r.stream).text();
      return { value: JSON.parse(text), etag: r.blob.etag };
    },
    async put(p, value, { ifMatch = null, create = false, ttlDays = null } = {}) {
      const { put, BlobPreconditionFailedError } = await load();
      const opts = { access: 'private', contentType: 'application/json', addRandomSuffix: false, cacheControlMaxAge: 60 };
      if (ifMatch) opts.ifMatch = ifMatch; else opts.allowOverwrite = !create;
      if (ttlDays) opts.ttlDays = ttlDays;
      try { await put(p, JSON.stringify(value), opts); }
      catch (e) {
        if (e instanceof BlobPreconditionFailedError || /already exists|precondition/i.test(String(e && e.message))) throw new Conflict();
        throw e;
      }
    },
  };
}

let backend = null;
export function pickBackend(env = process.env) {
  if (env.BWY_SHARED_DIR) return dirBackend(path.resolve(env.BWY_SHARED_DIR));
  if (env.BWY_SHARED === '0') return null;
  if (env.BLOB_STORE_ID || env.BLOB_READ_WRITE_TOKEN) return blobBackend();
  return null;
}
export const sharedOn = () => !!backend;
export const sharedKind = () => (backend ? backend.kind : 'none');
export function setBackend(b) { backend = b; }

// A random name for this instance (it only shows in the private health answer and a response header).
export const INSTANCE = crypto.randomBytes(4).toString('hex');

export async function readShared(p) {
  if (!backend) return null;
  const r = await backend.get(p);
  return r ? r.value : null;
}
export async function writeShared(p, value, opts = {}) {
  if (!backend) return;
  await backend.put(p, value, opts);
}
// Read, change and write back with a conditional write; a write that lost the race is tried again on the new
// value. fn gets the current value (null when there is none) and returns the new one, or undefined to leave it.
export async function updateShared(p, fn, { tries = 8, ttlDays = null } = {}) {
  if (!backend) return undefined;
  for (let i = 0; i < tries; i++) {
    const cur = await backend.get(p);
    const next = fn(cur ? cur.value : null);
    if (next === undefined) return cur ? cur.value : null;
    try { await backend.put(p, next, { ifMatch: cur ? cur.etag : null, create: !cur, ttlDays }); return next; }
    catch (e) { if (e.code !== 'conflict') throw e; await sleep(20 + Math.floor(Math.random() * 80) * (i + 1)); }
  }
  throw new Error('the shared store stayed busy');
}

// Section: CoinGecko usage across instances
// One record { total, month, cg, helius, jup, day, cgDay } as in data/usage.json. Each instance adds only its own
// new calls (with a conditional write) and reads the sum back, at most every few seconds. `total` starts from
// CG_USED_BEFORE, the calls this project made before it ran here.
const USAGE = 'usage/state.json';
const thisMonth = () => new Date().toISOString().slice(0, 7);
const thisDay = () => new Date().toISOString().slice(0, 10);
export function rollUsage(u, usedBefore = 0) {
  const m = thisMonth(), d = thisDay();
  const x = u && typeof u === 'object' ? u : { total: usedBefore };
  return { total: +x.total || 0, month: m, cg: x.month === m ? +x.cg || 0 : 0, helius: x.month === m ? +x.helius || 0 : 0, jup: x.month === m ? +x.jup || 0 : 0, day: d, cgDay: x.day === d ? +x.cgDay || 0 : 0 };
}
const remote = {
  snapshot: rollUsage(null, config.cgUsedBefore),
  pending: { cg: 0, helius: 0, jup: 0 },
  at: 0,
  ok: false,
  timer: null,
  busy: null,
};
// Calls this instance made that are not written to the shared record yet are added on top of what was read.
function usageNow() {
  const s = rollUsage(remote.snapshot, config.cgUsedBefore), p = remote.pending;
  return { total: s.total + p.cg, month: s.month, cg: s.cg + p.cg, helius: s.helius + p.helius, jup: s.jup + p.jup, day: s.day, cgDay: s.cgDay + p.cg };
}
// Writes this instance's new calls (if any) and reads the shared total back. Never throws: a failed sync keeps
// the calls pending and the last total read.
export function syncUsage() {
  if (!backend) return Promise.resolve();
  if (remote.busy) return remote.busy;
  remote.busy = (async () => {
    const add = { ...remote.pending };
    try {
      if (add.cg || add.helius || add.jup) {
        remote.pending.cg -= add.cg; remote.pending.helius -= add.helius; remote.pending.jup -= add.jup;
        try {
          remote.snapshot = await updateShared(USAGE, u => {
            const x = rollUsage(u, config.cgUsedBefore);
            return { ...x, total: x.total + add.cg, cg: x.cg + add.cg, cgDay: x.cgDay + add.cg, helius: x.helius + add.helius, jup: x.jup + add.jup };
          });
        } catch (e) {
          remote.pending.cg += add.cg; remote.pending.helius += add.helius; remote.pending.jup += add.jup;
          throw e;
        }
      } else {
        remote.snapshot = rollUsage(await readShared(USAGE), config.cgUsedBefore);
      }
      remote.at = Date.now(); remote.ok = true;
    } catch (e) {
      remote.ok = false;
      console.error('shared usage sync failed:', e && e.message);
    } finally { remote.busy = null; }
  })();
  return remote.busy;
}
// Reads the shared total again when the last read is older than maxAgeMs.
export function freshUsage(maxAgeMs = 5000) {
  if (!backend || Date.now() - remote.at < maxAgeMs) return Promise.resolve();
  return syncUsage();
}
function plugUsage() {
  useRemoteUsage({
    get: usageNow,
    add(key, n) {
      remote.pending[key] = (remote.pending[key] || 0) + n;
      if (!remote.timer) { remote.timer = setTimeout(() => { remote.timer = null; syncUsage(); }, 3000); remote.timer.unref?.(); }
    },
    flush: () => syncUsage(),
  });
}
export const usageState = () => ({ ...usageNow(), syncedAt: remote.at, ok: remote.ok, pending: { ...remote.pending } });

// Section: rate limit windows across instances
// Fixed windows (the current window of `ms` counted from the epoch): one small record per window and key. The
// key is hashed, so no address is written down. A request near a window border can count in two windows, so a
// visitor may get up to twice `max` across the border, never more inside one window.
const salt = () => crypto.createHash('sha256').update('bwy-rate:' + (config.cgKey || 'local')).digest('hex').slice(0, 16);
export const rateBlob = (name, key, ms, now = Date.now()) => `rl/${name}/${Math.floor(now / ms)}/${crypto.createHash('sha256').update(salt() + ':' + key).digest('hex').slice(0, 24)}.json`;
// Takes one slot, or none when `max` are taken. Returns true (taken), false (full) or null (the store could
// not be reached: the caller keeps its own per instance limit).
export async function takeShared(name, key, ms, max) {
  if (!backend) return true;
  let ok = false;
  try {
    await updateShared(rateBlob(name, key, ms), v => { const n = (v && +v.n) || 0; if (n >= max) { ok = false; return undefined; } ok = true; return { n: n + 1 }; }, { ttlDays: Math.max(1, Math.ceil(ms / 86400e3) + 1) });
    return ok;
  } catch (e) { console.error('shared rate limit failed:', e && e.message); return null; }
}
export async function untakeShared(name, key, ms) {
  if (!backend) return;
  try { await updateShared(rateBlob(name, key, ms), v => { const n = (v && +v.n) || 0; return n > 0 ? { n: n - 1 } : undefined; }); } catch { /* the slot stays taken */ }
}

// Section: results and running analyses
const resultBlob = id => `results/${id}.json`;
const jobBlob = id => `jobs/${id}.json`;
export async function putResult(result) {
  if (!backend) return;
  try { await writeShared(resultBlob(result.id), result, config.resultsMaxDays > 0 ? { ttlDays: Math.min(730, config.resultsMaxDays) } : {}); }
  catch (e) { console.error('could not share a result:', e && e.message); }
}
export async function fetchResult(id) {
  if (!backend) return null;
  try { return await readShared(resultBlob(id)); } catch (e) { console.error('could not read a shared result:', e && e.message); return null; }
}
// { status: 'running' | 'done' | 'error', at (ms), instance, error? }
export async function putJob(id, state) {
  if (!backend) return;
  try { await writeShared(jobBlob(id), { ...state, at: Date.now(), instance: INSTANCE }, { ttlDays: 1 }); }
  catch (e) { console.error('could not share a job state:', e && e.message); }
}
export async function fetchJob(id) {
  if (!backend) return null;
  try { return await readShared(jobBlob(id)); } catch { return null; }
}
// a running marker older than the function limit belongs to an instance that was stopped
export const jobAlive = (j, now = Date.now()) => !!(j && j.status === 'running' && now - (j.at || 0) < (config.functionMaxSeconds + 30) * 1000);

export function initShared(env = process.env) {
  backend = pickBackend(env);
  if (backend) plugUsage();
  return backend;
}
initShared();
