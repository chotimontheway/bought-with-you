// CoinGecko Pro API client, copied from Rug Detective and extended: one shared rate limiter, retries on
// 429 and 5xx, a monthly cap plus a lifetime cap (the 15,000 call development budget), a disk cache with a
// time to live per request, de-duplication of identical requests in flight, and record/replay for tests.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { config, dirs } from './config.mjs';
import { Limiter, sleep, addUsage, getUsage, isoMinute, nowSec } from './util.mjs';
import { replaying, replayGet, record } from './fixtures.mjs';

const BASE = 'https://pro-api.coingecko.com/api/v3';
const limiter = new Limiter({ rps: config.cgRpm / 60, concurrency: 6, name: 'coingecko' });
export const cgStats = { calls: 0, cached: 0 };
// 'busy' is emitted when CoinGecko answers 429 and we wait, so a running analysis can say so
export const cgEvents = new EventEmitter();
cgEvents.setMaxListeners(50);
// per analysis counters: run(fn) inside usageScope.run({ cg: 0, cached: 0, ... }, fn)
export const usageScope = new AsyncLocalStorage();
const scope = () => usageScope.getStore() || null;

export class CgError extends Error { constructor(msg, status, code = null) { super(msg); this.status = status; this.code = code; } }

export function budgetProblem() {
  if (replaying()) return null;
  const u = getUsage();
  if (u.total >= config.cgLifetimeCap && !config.cgBudgetOverride) return 'lifetime';
  if (u.cg >= config.cgMonthlyCap && !config.cgBudgetOverride) return 'monthly';
  if (u.cgDay >= config.cgDailyCap && !config.cgBudgetOverride) return 'daily';
  return null;
}

const cacheFile = p => path.join(dirs.cg, crypto.createHash('sha1').update(p).digest('hex') + '.json');
// finalAt (unix seconds): from when an answer for this path can no longer change (a closed time window plus
// the margin CoinGecko needs to index every trade). A forever entry is served only if it was written at or after
// that time; one written while the window was still open is read again once, so a crowd or a buy that CoinGecko
// had not indexed yet at the first read does not stay missing for good.
function readCache(p, ttl, finalAt = null) {
  if (!ttl) return undefined;
  const f = cacheFile(p);
  let j;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return undefined; }
  if (!j || typeof j.at !== 'number') return undefined;
  if (ttl !== Infinity && Date.now() - j.at > ttl * 1000) return undefined;
  if (ttl === Infinity && finalAt != null && j.at / 1000 < finalAt) return undefined;
  // a body that is not an object (an unreadable answer stored by an older version) is a miss, never an answer
  if (!j.body || typeof j.body !== 'object') return undefined;
  return j.body;
}
function writeCache(p, body) {
  const f = cacheFile(p);
  try { fs.writeFileSync(f + '.tmp', JSON.stringify({ at: Date.now(), body })); fs.renameSync(f + '.tmp', f); } catch (e) { console.error('cache write failed:', e.message); }
}

const inflight = new Map();

// Deletes disk cache files older than `days` (by file time), and stored analysis results older than
// `resultDays` (they hold every followed wallet address and would otherwise pile up for good). Returns how many
// files were removed.
export function sweepCache(days = config.cacheMaxDays, resultDays = config.resultsMaxDays) {
  let n = 0;
  const sweepDir = (dir, d) => {
    if (!(d > 0)) return;
    const cut = Date.now() - d * 86400e3;
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const f of names) {
      const file = path.join(dir, f);
      try { if (fs.statSync(file).mtimeMs < cut) { fs.unlinkSync(file); n++; } } catch { /* gone already */ }
    }
  };
  for (const dir of [dirs.cg, dirs.img]) sweepDir(dir, days);
  sweepDir(dirs.results, resultDays);
  return n;
}
// a 404 (token or pool CoinGecko does not track) is remembered for 10 minutes, so asking again costs nothing
const notFound = new Map();
const NOT_FOUND_TTL = 600e3;

// While recording fixtures (BWY_RECORD), each path is fetched once per process, so every demo in one snapshot run
// sees the same answer for a shared path (SOL price, token detail) and the replay gives back exactly its result.
const recorded = new Map();

// ttl in seconds: 0 = never cached, Infinity = forever (answers that can no longer change). finalAt: see readCache.
export async function cg(p, { ttl = 0, finalAt = null } = {}) {
  if (replaying()) { const s = scope(); if (s) s.cached++; return replayGet('cg', p); }
  if (config.record && recorded.has(p)) { const s = scope(); if (s) s.cached++; return recorded.get(p); }
  if (config.record) { const body = await cgCached(p, ttl, finalAt); recorded.set(p, body); return body; }
  return cgCached(p, ttl, finalAt);
}
async function cgCached(p, ttl, finalAt) {
  const hit = readCache(p, ttl, finalAt);
  if (hit !== undefined) { cgStats.cached++; const s = scope(); if (s) s.cached++; record('cg', p, hit); return hit; }
  if (inflight.has(p)) { const s = scope(); if (s) s.cached++; return inflight.get(p); }
  const nf = notFound.get(p);
  if (nf && Date.now() - nf.at < NOT_FOUND_TTL) { cgStats.cached++; throw new CgError(nf.msg, 404); }
  const job = fetchLive(p, ttl).finally(() => inflight.delete(p));
  inflight.set(p, job);
  return job;
}

async function fetchLive(p, ttl) {
  if (!config.cgKey) throw new CgError('COINGECKO_API_KEY is not set', 401, 'nokey');
  const b = budgetProblem();
  if (b) throw new CgError(b === 'lifetime' ? 'The CoinGecko call budget for this install is used up (CG_LIFETIME_CAP)' : b === 'daily' ? 'The daily CoinGecko call cap is reached (CG_DAILY_CAP)' : 'The monthly CoinGecko call cap is reached (CG_MONTHLY_CAP)', 503, 'budget');
  for (let i = 0; i < 6; i++) {
    const res = await limiter.run(async () => {
      cgStats.calls++; addUsage('cg');
      const s = scope(); if (s) s.cg++;
      try {
        const r = await fetch(BASE + p, { headers: { 'x-cg-pro-api-key': config.cgKey, accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
        const body = await r.json().catch(() => null);
        return { status: r.status, body };
      } catch (e) { return { status: 0, body: null, err: e.message }; }
    });
    // a 200 whose body could not be read (not JSON, or the timeout or a dropped connection hit while it was read)
    // is retried like a 5xx and never cached: a cached null would make a closed window read as empty forever
    if (res.status === 200 && (!res.body || typeof res.body !== 'object')) { await sleep(1000 * (i + 1)); continue; }
    if (res.status === 200) {
      limiter.ok();
      if (ttl) writeCache(p, res.body);
      record('cg', p, res.body);
      return res.body;
    }
    // the busy step goes to the analysis that is waiting (its usage scope), not to every running one
    if (res.status === 429) { limiter.throttled(); cgEvents.emit('busy', scope()); await sleep(2000 * (i + 1)); continue; }
    if (res.status === 0 || res.status >= 500) { await sleep(1000 * (i + 1)); continue; }
    const msg = res.body?.error || res.body?.errors?.[0]?.title || res.body?.status?.error_message || JSON.stringify(res.body).slice(0, 200);
    const text = `CoinGecko ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`;
    // "Invalid token" (an address that is not a token, such as a wallet pasted as a token) is final like a 404:
    // answered and remembered as "not tracked", so a retry does not spend another call
    if (res.status === 400 && /invalid token/i.test(text)) {
      notFound.set(p, { at: Date.now(), msg: text });
      if (notFound.size > 5000) notFound.delete(notFound.keys().next().value);
      throw new CgError(text, 404);
    }
    if (res.status === 404) {
      notFound.set(p, { at: Date.now(), msg: text });
      if (notFound.size > 5000) notFound.delete(notFound.keys().next().value);
    }
    throw new CgError(text, res.status);
  }
  throw new CgError('CoinGecko request failed after retries: ' + p.split('?')[0], 503, 'retries');
}

// Section: endpoints (letters as in the spec)
const net = 'solana';
export const FINAL_MARGIN = 3600;
const closed = (to, now = nowSec()) => to < now - FINAL_MARGIN;

// A: current holdings of a wallet
export const walletBalances = (w, page = 1) => cg(`/onchain/wallets/${w}/balances?networks=solana&per_page=100${page > 1 ? `&page=${page}` : ''}`, { ttl: 300 });
// B: tokens the wallet ever traded, with CoinGecko PnL (sold ones included)
export const walletPnl = w => cg(`/onchain/wallets/${w}/pnl?networks=solana&per_page=100&sort=total_buy_usd_desc`, { ttl: 300 });

// C / E: one wallet's trades of one token in [from, to] (unix seconds, sent as ISO minutes; at most 30 days).
// Newest first from CoinGecko; returned oldest first. capped = more pages existed than maxPages.
export async function walletTrades(w, mint, from, to, { maxPages = 2, now = nowSec() } = {}) {
  // a window that ended in the last two minutes is read again after a minute; one that ended earlier (such as
  // the 10 minute rounded end used for crowd wallets) after 10 minutes
  const ttl = closed(to, now) ? Infinity : now - to < 120 ? 60 : 600;
  const out = []; let cursor = null, pages = 0, capped = false;
  do {
    const j = await cg(`/onchain/networks/${net}/wallets/${w}/trades?token=${mint}&from=${isoMinute(from)}&to=${isoMinute(to)}&per_page=300&include_anomalous=true${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { ttl, finalAt: to + FINAL_MARGIN });
    pages++;
    for (const d of j?.data || []) out.push(d.attributes);
    cursor = j?.meta?.next_cursor || null;
    if (cursor && pages >= maxPages) { capped = true; break; }
  } while (cursor);
  return { trades: sortTrades(uniqTrades(out)), pages, capped };
}

// a trade on a page or window border can come back twice
export const tradeKey = t => t.tx_hash + ':' + t.pool_address + ':' + t.from_token_amount + ':' + t.to_token_amount + ':' + t.kind;
export function uniqTrades(list) {
  const seen = new Set(), out = [];
  for (const t of list) { const k = tradeKey(t); if (!seen.has(k)) { seen.add(k); out.push(t); } }
  return out;
}

// D: every trade of a token in [from, to] (unix, both inclusive), up to maxPages pages of 300.
export async function tokenTradesRange(mint, from, to, { maxPages = 10, now = nowSec(), noCache = false } = {}) {
  const ttl = noCache ? 0 : closed(to, now) ? Infinity : 60;
  const out = []; let cursor = null, pages = 0, capped = false;
  do {
    const j = await cg(`/onchain/networks/${net}/tokens/${mint}/trades/range?from=${from}&to=${to}&per_page=300&include_anomalous=true${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { ttl, finalAt: to + FINAL_MARGIN });
    pages++;
    for (const d of j?.data || []) out.push(d.attributes);
    cursor = j?.meta?.next_cursor || null;
    if (cursor && pages >= maxPages) { capped = true; break; }
  } while (cursor);
  return { trades: sortTrades(uniqTrades(out)), pages, capped };
}

export function sortTrades(list) {
  return list.slice().sort((x, y) => (+x.block_number - +y.block_number) || (x.block_timestamp < y.block_timestamp ? -1 : x.block_timestamp > y.block_timestamp ? 1 : 0));
}

// F: token detail with its top pools
export const getToken = mint => cg(`/onchain/networks/${net}/tokens/${mint}?include=top_pools`, { ttl: 60 });
// H: all pools of the token (page 1), for the launch time and SOL/USD pools beyond the top 3
export const getTokenPools = mint => cg(`/onchain/networks/${net}/tokens/${mint}/pools?page=1`, { ttl: 600 });
// G: reserves split by side, up to 30 pools
export const getPoolsMulti = pools => cg(`/onchain/networks/${net}/pools/multi/${pools.slice(0, 30).join(',')}?include_composition=true`, { ttl: 60 });
// I: top 40 holders with cost data (beta)
export const getTopHolders = mint => cg(`/onchain/networks/${net}/tokens/${mint}/top_holders?holders=40&include_pnl_details=true`, { ttl: 600 });
// J: candles of the most liquid pool, newest first
export function getOhlcv(mint, tf, { before, limit = 1000, now = nowSec() } = {}) {
  const ttl = before && closed(before, now) ? Infinity : 300;
  return cg(`/onchain/networks/${net}/tokens/${mint}/ohlcv/${tf}?aggregate=1&limit=${limit}${before ? `&before_timestamp=${before}` : ''}&include_empty_intervals=true`, { ttl, finalAt: before ? before + FINAL_MARGIN : null });
}
// K: SOL price in USD from CoinGecko's coin price (with its update time). The on-chain WSOL token price is not
// used: it was seen standing still at one value for over an hour while SOL moved.
export const SOL_STALE = 15 * 60;
export async function getSolPrice({ now = nowSec() } = {}) {
  const j = await cg('/simple/price?ids=solana&vs_currencies=usd&include_last_updated_at=true', { ttl: 60 });
  const usd = +j?.solana?.usd || null;
  const at = +j?.solana?.last_updated_at || null;
  return { usd, at, fresh: !!(usd && at && now - at <= SOL_STALE) };
}
// L: token transfers of a wallet (to explain a "moved" bag)
export const getTransfers = (w, mint) => cg(`/onchain/networks/${net}/wallets/${w}/transfers?token=${mint}&per_page=300`, { ttl: 300 });
// M: several tokens at once
export const getTokensMulti = mints => cg(`/onchain/networks/${net}/tokens/multi/${mints.slice(0, 30).join(',')}?include=top_pools`, { ttl: 60 });

// The name, symbol and image of a token from an answer already in the disk cache, whatever its age (they do
// not change), or null. Never calls CoinGecko: used where a page only wants to name a token it has not read.
export function cachedTokenInfo(mint) {
  if (replaying()) return null;
  let j;
  try { j = JSON.parse(fs.readFileSync(cacheFile(`/onchain/networks/${net}/tokens/${mint}?include=top_pools`), 'utf8')); } catch { return null; }
  const a = j?.body?.data?.attributes;
  if (!a || (!a.symbol && !a.name)) return null;
  return { symbol: a.symbol ?? null, name: a.name ?? null, image: a.image_url && a.image_url !== 'missing.png' ? a.image_url : null };
}
