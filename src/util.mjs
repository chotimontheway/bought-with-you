// Small shared helpers: rate limiting, bounded concurrency, usage counters, statistics, time maths.
// Limiter, mapLimit, seededRandom, sample, median and safeMessage are copied from Rug Detective.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.mjs';

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const iso = t => new Date(t * 1000).toISOString().replace('.000Z', 'Z');
// CoinGecko wallet trades take from/to as ISO minutes (the form the probe proved: 2026-12-05T17:09)
export const isoMinute = t => new Date(Math.floor(t / 60) * 60 * 1000).toISOString().slice(0, 16);
export const unix = s => Math.floor(Date.parse(s) / 1000);
export const isAddress = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
export const isSignature = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(s);
export const nowSec = () => Math.floor(Date.now() / 1000);

// Error text that is safe to show to visitors: no URLs, no keys, short.
export function safeMessage(e) {
  let m = String((e && e.message) || e || 'Unknown error');
  for (const k of [config.cgKey, config.heliusKey, config.rpcUrl]) {
    if (k && k.length >= 8) m = m.split(k).join('[hidden]');
  }
  m = m.replace(/https?:\/\/[^\s'"]+/g, '[url]').replace(/((?:api[-_]?)?key|token|secret)=[^\s&'"]+/gi, '$1=[hidden]');
  return m.length > 300 ? m.slice(0, 297) + '...' : m;
}

// Token bucket with a concurrency cap. Rate adapts: halves on a 429, creeps back up on success.
export class Limiter {
  constructor({ rps, concurrency, minRps = 0.3, name = '' }) {
    this.maxRps = rps; this.rps = rps; this.minRps = minRps; this.conc = concurrency; this.name = name;
    this.active = 0; this.queue = []; this.next = 0; this.okStreak = 0;
  }
  async run(fn) {
    await new Promise(res => { this.queue.push(res); this.#pump(); });
    try { return await fn(); } finally { this.active--; this.#pump(); }
  }
  #pump() {
    if (this.timer) return;
    while (this.queue.length && this.active < this.conc) {
      const now = Date.now();
      if (now < this.next) { this.timer = setTimeout(() => { this.timer = null; this.#pump(); }, this.next - now); return; }
      this.next = Math.max(now, this.next) + 1000 / this.rps;
      this.active++;
      this.queue.shift()();
    }
  }
  throttled() { this.rps = Math.max(this.minRps, this.rps / 2); this.okStreak = 0; this.next = Date.now() + 1500; }
  ok() { if (++this.okStreak >= 20 && this.rps < this.maxRps) { this.rps = Math.min(this.maxRps, this.rps * 1.15); this.okStreak = 0; } }
}

// Run fn over items with at most n in flight; keeps input order in the result.
export async function mapLimit(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  async function worker() { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

// Usage counters in data/usage.json: { total, month, cg, helius, jup, day, cgDay }. `total` counts CoinGecko
// calls over the life of this install (the 15,000 development budget); `cg` counts them in the current month and
// `cgDay` in the current UTC day (so one day of heavy traffic cannot use up the whole budget). Several
// processes (server, snapshot script) may run at once, so each flush re-reads the file and adds only this
// process's new calls.
const usageFile = path.join(config.dataDir, 'usage.json');
const month = () => new Date().toISOString().slice(0, 7);
const day = () => new Date().toISOString().slice(0, 10);
const pending = { cg: 0, helius: 0, jup: 0 };
function readUsageFile() {
  let u = null;
  try { u = JSON.parse(fs.readFileSync(usageFile, 'utf8')); } catch { u = null; }
  if (!u || typeof u !== 'object') u = {};
  const m = month(), d = day();
  // syncBase: the joint totals at the last npm run usage:sync (scripts/sync-usage.mjs), kept across flushes
  return { total: +u.total || 0, month: m, cg: u.month === m ? +u.cg || 0 : 0, helius: u.month === m ? +u.helius || 0 : 0, jup: u.month === m ? +u.jup || 0 : 0, day: d, cgDay: u.day === d ? +u.cgDay || 0 : 0, ...(u.syncBase && typeof u.syncBase === 'object' ? { syncBase: u.syncBase } : {}) };
}
let base = readUsageFile();
// when base was read, and the file time it saw: calls flushed by another process (npm run verify, snapshot,
// analyze) change the file, and getUsage reads it again so the budget gates see them
let baseAt = Date.now(), baseMtime = usageMtime();
function usageMtime() { try { return fs.statSync(usageFile).mtimeMs; } catch { return 0; } }
const USAGE_RECHECK_MS = 3000;
let saveTimer = null;
export function flushUsage() {
  if (remoteUsage) return remoteUsage.flush();
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (!pending.cg && !pending.helius && !pending.jup) return;
  const u = readUsageFile();
  u.total += pending.cg; u.cg += pending.cg; u.cgDay += pending.cg; u.helius += pending.helius; u.jup += pending.jup;
  pending.cg = pending.helius = pending.jup = 0;
  try { fs.writeFileSync(usageFile + '.tmp', JSON.stringify(u)); fs.renameSync(usageFile + '.tmp', usageFile); } catch (e) { console.error('could not save usage:', e.message); }
  base = u; baseAt = Date.now(); baseMtime = usageMtime();
}
// Serverless: the counters live in a store shared by every instance (src/shared.mjs plugs itself in here), and
// data/usage.json is not used.
let remoteUsage = null;
export function useRemoteUsage(r) { remoteUsage = r; }
export function addUsage(key, n = 1) {
  if (config.fixtures && !config.countFixtures) return;
  if (remoteUsage) return remoteUsage.add(key, n);
  pending[key] = (pending[key] || 0) + n;
  if (!saveTimer) { saveTimer = setTimeout(flushUsage, 1000); saveTimer.unref?.(); }
}
export function getUsage() {
  if (remoteUsage) return remoteUsage.get();
  if (base.month !== month() || base.day !== day()) { base = readUsageFile(); baseAt = Date.now(); baseMtime = usageMtime(); }
  else if (Date.now() - baseAt > USAGE_RECHECK_MS) {
    baseAt = Date.now();
    const mt = usageMtime();
    if (mt !== baseMtime) { base = readUsageFile(); baseMtime = mt; }
  }
  return { total: base.total + pending.cg, month: base.month, cg: base.cg + pending.cg, helius: base.helius + pending.helius, jup: base.jup + pending.jup, day: base.day, cgDay: base.cgDay + pending.cg };
}
process.on('exit', flushUsage);

// Deterministic random numbers from a string seed, so a sample can be reproduced exactly.
export function seededRandom(seed) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
export function sample(arr, n, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}

export const round = (x, d = 2) => (x == null || !isFinite(x) ? x : Math.round(x * 10 ** d) / 10 ** d);
export const sum = (arr, f = x => x) => arr.reduce((a, x) => a + (f(x) || 0), 0);
export function median(arr) { if (!arr.length) return null; const s = arr.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
// en dash and em dash, written by code point
const DASHES = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`, "g");
// token names and symbols come from outside; keep dash characters the copy rules forbid out of our pages
// CoinGecko sends token names already HTML escaped ("Hims &amp; Hers"); the page prints them as text, so the
// common entities are turned back into their characters here, once, before the API answers, the share card and
// the Blink text use them. &amp; goes last, so "&amp;lt;" stays the literal text "&lt;".
const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'", '&apos;': "'", '&nbsp;': ' ' };
export function decodeEntities(s) {
  return String(s)
    .replace(/&(?:lt|gt|quot|apos|nbsp|#39|#x27);/gi, m => ENTITIES[m.toLowerCase()] ?? m)
    .replace(/&#(\d{1,6});/g, (m, d) => { const c = +d; return c > 31 && c < 0x110000 && (c < 0xd800 || c > 0xdfff) ? String.fromCodePoint(c) : m; })
    .replace(/&amp;/gi, '&');
}
export const cleanText = s => (s == null ? null : decodeEntities(s).replace(DASHES, '-').slice(0, 80));
export const num = x => (x == null || x === '' || !isFinite(+x) ? null : +x);

// Section: time windows
export const DAY = 86400;
export const MAX_SPAN = 30 * DAY;
// CoinGecko wallet trades take ISO minutes and read `to` as that instant (from=17:09&to=17:09 is empty), so
// windows share their borders (a trade on a border second can come back twice and is de-duplicated). Each
// window is one minute shorter than the 30 day limit.
export const SPAN = MAX_SPAN - 60;
// "now" for slow moving CoinGecko time parameters (candles): rounded down to 10 minutes (stable cache keys for
// 10 minutes) and one minute back, so `to` is never in the future.
export const nowFloor = (now = nowSec()) => Math.floor(now / 600) * 600 - 60;
export const minuteOf = t => Math.floor(t / 60) * 60;
// The newest `to` for trades: the start of the minute before this one. A buy from a few minutes ago can then be
// found and followed (rounding to 10 minutes would hide it), and `to` is still never in the future.
export const nowTo = (now = nowSec()) => minuteOf(now) - 60;

// The crowd window for a buy minute: 60 s is that minute; 300 and 900 s are centred on it. `to` never passes
// the last finished second; a window that has not ended yet is cut there and marked `open` (with its full end),
// so the page can say so and the result is not kept as if it were complete.
export function crowdWindow(minute, seconds, now = nowSec()) {
  const w = [60, 300, 900].includes(+seconds) ? +seconds : 60;
  const from = minute - Math.round((w - 60) / 2 / 60) * 60;
  const end = from + w - 1;
  const to = Math.min(end, now - 1);
  return to < end ? { from, to, seconds: w, open: true, end } : { from, to, seconds: w };
}

// Windows walking back from nowTo, newest first. Their borders are fixed multiples of SPAN counted from the
// unix epoch, so every window but the newest keeps the same from/to (and the same cache key) as time passes:
// [k * SPAN, (k + 1) * SPAN]. The newest runs from its border to nowTo and can be short, so one more window
// is added when needed to reach back 180 days.
export function backWindows(now = nowSec(), count = 7) {
  const out = [];
  const to0 = nowTo(now);
  // (to0 - 1) so a `to` that falls exactly on a border never makes an empty newest window
  let from = Math.floor((to0 - 1) / SPAN) * SPAN;
  out.push({ from, to: to0 });
  for (let i = 1; i < count || to0 - out[out.length - 1].from < 180 * DAY; i++) { out.push({ from: from - SPAN, to: from }); from -= SPAN; }
  return out;
}

// Forward windows from a start minute, at most `count`, never past nowTo. A buy in the minute that just ended
// (start = nowTo) still gets that one minute when it is over by a few seconds.
export function forwardWindows(from, now = nowSec(), count = 6) {
  const end = nowTo(now), out = [];
  let a = minuteOf(from);
  if (a >= end) { if (a + 60 <= now - 5) out.push({ from: a, to: a + 60 }); return out; }
  for (let i = 0; i < count && a < end; i++) { const b = Math.min(end, a + SPAN); out.push({ from: a, to: b }); a = b; }
  return out;
}

// Decimal string to integer raw amount (BigInt), without going through floating point.
export function toRaw(amount, decimals) {
  const s = String(amount ?? '0').trim();
  if (!/^\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s)) return 0n;
  if (/e/i.test(s)) return BigInt(Math.floor(+s * 10 ** decimals));
  const [i, f = ''] = s.split('.');
  return BigInt(i + f.slice(0, decimals).padEnd(decimals, '0'));
}
export const fromRaw = (raw, decimals) => Number(BigInt(raw)) / 10 ** decimals;
