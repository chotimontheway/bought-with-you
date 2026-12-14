// Web app and JSON API (node:http, no dependencies). API keys never leave this process: the browser only sees
// results. Requests are not logged, so a wallet and a mint are never written down next to an IP.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config, ROOT, dirs, QUOTES } from './config.mjs';
import { isAddress, getUsage, safeMessage, num, cleanText, nowSec, nowTo } from './util.mjs';
import { walletBalances, walletPnl, getTokensMulti, getToken, getTopHolders, budgetProblem, CgError, sweepCache, cachedTokenInfo } from './coingecko.mjs';
import { findBuys } from './crowd.mjs';
import { getMint, balances, txStatus, decodeTxKeys, isPubkey, isTxSignature, rpcMode, isMintAccount } from './solana.mjs';
import { rawQuote, quoteSummary, quoteTime, swapTx, NoRoute } from './jupiter.mjs';
import { sellNow, estimateWords } from './value.mjs';
import { buildQueue } from './queue.mjs';
import { queueSentence, headline, fmtUtc } from './headline.mjs';
import { normalizeInput, AppError, MESSAGES, MAX_AGE } from './analyze.mjs';
import { loadPoolsPublic } from './pools.mjs';
import { startAnalysis, getJob, getResult, getExample, loadExamples, exampleFor, storedResult, lineFull, errorBody, warmResult, remoteJob, isSnapshot, knownToken, BUDGET_MESSAGE, FAILED_MESSAGE, NOKEY_MESSAGE } from './jobs.mjs';
import { sharedOn, sharedKind, takeShared, untakeShared, freshUsage, usageState, INSTANCE } from './shared.mjs';
import { ACTIONS_CORS_HEADERS, actionsJson, actionGet, actionGetForMint, actionOpen, actionMine, parseRef } from './actions.mjs';
import { cardSvg, defaultCardSvg } from './card.mjs';
import { pulseFor } from './pulse.mjs';
import { peakMinute } from './moments.mjs';
import { resultId } from './analyze.mjs';

const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
export const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'self'; img-src 'self' data: blob: https://assets.geckoterminal.com https://coin-images.coingecko.com; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

function send(res, code, body, { type = 'application/json', headers = {} } = {}) {
  if (res.headersSent) return res.end();
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...SECURITY, ...headers });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}
// the share card is a picture with its fonts and style inside: no scripts, nothing loaded from anywhere
const CARD_CSP = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; frame-ancestors 'none'";
const fail = (res, code, error, extra = {}) => send(res, code, { error, ...extra });

// Behind a reverse proxy (TRUST_PROXY=1) every request comes from the proxy, so the visitor's address is read
// from x-forwarded-for. A proxy appends the address it saw to the END of that header and keeps whatever the
// client sent in front (nginx: proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for), so only the
// right-most entry can be trusted; with more proxies in a row, TRUST_PROXY_HOPS counts them. Set TRUST_PROXY
// only when the server can be reached through that proxy alone, since a direct client could write the header.
export function clientIpOf(xff, remote, { trust = config.trustProxy, hops = config.trustProxyHops } = {}) {
  if (trust) {
    const list = String(xff || '').split(',').map(x => x.trim()).filter(Boolean);
    const ip = list[list.length - Math.max(1, hops)];
    if (ip) return ip;
  }
  return remote || '?';
}
// The key every per visitor limit is counted under. An IPv6 visitor usually has a whole /64 (or more) to pick
// addresses from, so IPv6 addresses count by their /64 prefix; IPv4 (also written as ::ffff:a.b.c.d) as it is.
export function rateKeyOf(ip) {
  let s = String(ip || '?').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const mapped = s.match(/^(?:0{0,4}:){0,5}(?:0{0,4}:)?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/) || s.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return mapped[1];
  if (!s.includes(':')) return s;
  // an IPv4 tail (::1.2.3.4) becomes two groups
  s = s.replace(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/, (_, a, b, c, d) => ((+a << 8) | +b).toString(16) + ':' + ((+c << 8) | +d).toString(16));
  const [head, tail] = s.split('::');
  const hs = head ? head.split(':') : [], ts = tail != null && tail !== '' ? tail.split(':') : [];
  const groups = tail != null ? [...hs, ...Array(Math.max(0, 8 - hs.length - ts.length)).fill('0'), ...ts] : hs;
  if (groups.length !== 8 || !groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) return s;
  return groups.slice(0, 4).map(g => parseInt(g, 16).toString(16)).join(':') + '::/64';
}
const clientIp = req => rateKeyOf(clientIpOf(req.headers['x-forwarded-for'], req.socket.remoteAddress));
// a request from this machine itself, with no proxy in front (TRUST_PROXY off)
export const isLocalAddress = (remote, { trust = config.trustProxy } = {}) => !trust && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(String(remote || ''));
// PUBLIC_ORIGIN on this machine (localhost, 127.0.0.1 or ::1): the site is not served to the public
export function isLocalOrigin(origin) {
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname.toLowerCase()); } catch { return false; }
}
// the budget counters go to a request from this machine, and by default only while the site is local: behind a
// proxy on the same host with TRUST_PROXY forgotten, every visitor would look local
export const healthDetailsFor = (remote, { trust = config.trustProxy, flag = config.healthDetails, origin = config.publicOrigin } = {}) =>
  isLocalAddress(remote, { trust }) && (flag != null ? flag : isLocalOrigin(origin));
const isLocalRequest = req => healthDetailsFor(req.socket.remoteAddress);

// A browser on another site must not be able to start analyses or swaps with its visitors' IPs: POST needs a
// JSON body (which forces a CORS preflight this server never approves outside the actions routes) and, when the
// browser sends an Origin, it must be this site.
function sameSite(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (config.allowedOrigins.includes(origin) || origin === config.publicOrigin) return true;
  try { return new URL(origin).host === String(req.headers.host || ''); } catch { return false; }
}

// A request the browser marks as sent by another site (Sec-Fetch-Site: cross-site), or with an Origin that is
// not this site. Requests without these headers (curl, a link typed in) pass.
export function apiCallerOk(req) {
  if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') return false;
  return sameSite(req);
}

// DNS rebinding: a page on another domain whose name later points at 127.0.0.1 sends its own Host header. Only
// the hosts this server is meant to be reached by are answered (the Solana Actions routes stay open to all).
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
export function allowedHosts() {
  const set = new Set();
  for (const h of LOCAL_HOSTS) { set.add(`${h}:${config.port}`); if (config.port === 80) set.add(h); }
  for (const o of [config.publicOrigin, ...config.allowedOrigins]) {
    try { const u = new URL(o); set.add(u.host.toLowerCase()); } catch { /* not a URL */ }
  }
  for (const h of config.allowedHosts) set.add(h);
  return set;
}
const HOSTS = allowedHosts();
const hostOk = req => HOSTS.has(String(req.headers.host || '').toLowerCase());

// Section: rate limits (sliding windows in memory)
class Window {
  constructor(ms, max) { this.ms = ms; this.max = max; this.hits = new Map(); this.name = ''; }
  take(key) {
    const now = Date.now();
    const list = (this.hits.get(key) || []).filter(t => now - t < this.ms);
    if (list.length >= this.max) { this.hits.set(key, list); return false; }
    list.push(now); this.hits.set(key, list);
    return true;
  }
  // give back the last slot taken (when a later check refuses the request)
  untake(key) { const list = this.hits.get(key); if (list && list.length) list.pop(); }
  // seconds until this key can take a slot again (0 when it can now)
  retryIn(key) {
    const now = Date.now();
    const live = (this.hits.get(key) || []).filter(t => now - t < this.ms);
    return live.length < this.max ? 0 : Math.max(1, Math.ceil((live[0] + this.ms - now) / 1000));
  }
  sweep() { const now = Date.now(); for (const [k, l] of this.hits) if (!l.some(t => now - t < this.ms)) this.hits.delete(k); }
}
const LIMITS = {
  analysesIp: new Window(3600e3, config.analysesPerIpPerHour),
  analysesIpDay: new Window(86400e3, config.analysesPerIpPerDay),
  analysesAll: new Window(3600e3, config.analysesPerHour),
  // per visitor limits are a small share of the server wide ones, so one address cannot use up the hour (or,
  // through it, the daily CoinGecko cap) for everyone
  lookup: new Window(600e3, config.lookupsPerIp10Min),
  lookupDay: new Window(86400e3, config.lookupsPerIpPerDay),
  lookupAll: new Window(3600e3, config.lookupsPerHour),
  // CoinGecko fallback for sell quotes when Jupiter has no answer (about 3 calls each): per visitor and server wide
  quoteFallbackIp: new Window(3600e3, 10),
  quoteFallbackIpDay: new Window(86400e3, 30),
  quoteFallback: new Window(3600e3, config.quoteFallbacksPerHour),
  // queue checks (about 4 CoinGecko calls each): 3 per 10 minutes and 6 per hour per visitor, a fifth of the hour
  queue: new Window(600e3, 3),
  queueIpHour: new Window(3600e3, 6),
  queueIpDay: new Window(86400e3, 24),
  queueAll: new Window(3600e3, config.queueChecksPerHour),
  quote: new Window(60e3, 30),
  quoteAll: new Window(60e3, config.quotesPerMinute),
  swap: new Window(60e3, 10),
  swapAll: new Window(60e3, config.swapsPerMinute),
  // a sale's status is polled every 3 seconds for 90 seconds (30 checks)
  tx: new Window(60e3, 30),
  txAll: new Window(60e3, config.txChecksPerMinute),
  img: new Window(60e3, 120),
  // image fetches that miss the cache, server wide
  imgAll: new Window(60e3, config.imgFetchesPerMinute),
  actions: new Window(60e3, 120),
  // crowd check-ins: one Solana read per 100 wallets and about one CoinGecko call each
  pulse: new Window(600e3, 4),
  pulseIpDay: new Window(86400e3, 48),
  pulseAll: new Window(3600e3, config.pulsesPerHour),
  // reading results and the examples list (cheap, but not free)
  read: new Window(60e3, 120),
  // share cards are shown on other sites, so a page with many of them is normal: a generous window
  card: new Window(60e3, 240),
};
for (const [k, w] of Object.entries(LIMITS)) w.name = k;
setInterval(() => { for (const w of Object.values(LIMITS)) w.sweep(); }, 300e3).unref();
// Serverless: every instance has its own copy of the windows above, so the ones that guard CoinGecko spending
// (analyses, lookups, queue checks, check-ins, quote estimates) are also counted in the shared store. Call this
// after the local windows took the request: it takes a slot in each shared window or, when one is full, gives
// back the shared and local slots taken and returns the window that refused (null when all took it). A store
// that cannot be reached leaves the per instance windows as the only limit.
export async function takeSharedEach(pairs) {
  if (!sharedOn()) return null;
  const done = [];
  for (const [w, k] of pairs) {
    const ok = await takeShared(w.name, k, w.ms, w.max);
    if (ok === false) {
      for (const [dw, dk] of done) await untakeShared(dw.name, dk, dw.ms);
      for (const [lw, lk] of pairs) lw.untake(lk);
      return w;
    }
    if (ok) done.push([w, k]);
  }
  return null;
}
// seconds until a shared (fixed) window starts again: the windows are counted from the epoch in steps of w.ms
export const sharedRetryIn = (w, now = Date.now()) => Math.max(1, Math.ceil(((Math.floor(now / w.ms) + 1) * w.ms - now) / 1000));
// "about 25 minutes", "about 3 hours"
export const waitWords = sec => { const m = Math.max(1, Math.ceil(sec / 60)); return m < 120 ? `about ${m} ${m === 1 ? 'minute' : 'minutes'}` : `about ${Math.round(m / 60)} hours`; };
// A 429 that says how long to wait, in a retry-after header and a retryAfter field (seconds), so the page can
// say it and lock its retry button. Returns false (for the gates that answer the refusal themselves).
export function refuseRate(res, message, wait) {
  const sec = Math.max(1, Math.ceil(+wait || 60));
  res.setHeader('retry-after', String(sec));
  fail(res, 429, message, { code: 'rate', retryAfter: sec });
  return false;
}
// The wait for the window that refused: the shared (fixed) one when the store refused, else the local one.
export const refusedWait = (w, key, shared) => (shared ? sharedRetryIn(w) : w.retryIn(key));
// the refusal of a new analysis, with the wait: kind is 'hour' or 'day' (this visitor) or 'all' (the whole site)
export function analysisLimitWords(kind, wait) {
  if (kind === 'all') return `We take a limited number of new analyses per hour and that many are already in. The next one opens in ${waitWords(wait)}. The examples still work.`;
  const n = kind === 'day' ? config.analysesPerIpPerDay : config.analysesPerIpPerHour;
  return `Limit of ${n} new analyses per ${kind} reached. You can start another in ${waitWords(wait)}. Results you already ran stay open.`;
}
// a lookup counts against the visitor's 10 minute and daily allowance together
// takes a slot in every window, or in none: a refusal anywhere gives back the slots already taken. Returns the
// first window that refused (null when all took the request).
function takeEach(pairs) {
  const done = [];
  for (const [w, k] of pairs) {
    if (!w.take(k)) { for (const [dw, dk] of done) dw.untake(dk); return w; }
    done.push([w, k]);
  }
  return null;
}
// One window of the last 30 days ending now, starting on a whole minute (CoinGecko reads up to 30 days at once).
export const rollingWindow = now => { const to = nowTo(now); return { from: Math.ceil((to - 30 * 86400) / 60) * 60, to }; };
// The "no buy found" answer names the span really searched (from `from`, unix seconds, to now), at most 180 days,
// and says so when CoinGecko's profit and loss list for the wallet has no row for the token either.
export function noBuysMessage(from, now, { pnlListed = true } = {}) {
  const days = from != null ? Math.max(1, Math.min(180, Math.round((now - from) / 86400))) : 180;
  return `We could not find a buy of this token from this wallet in the last ${days} days.${pnlListed ? '' : " CoinGecko's profit and loss list for this wallet does not include it either."} If you bought through an exchange account, the trade is not on chain.`;
}
export const NO_BUY_ON_RECORD = 'CoinGecko has trades of this token for this wallet, but no buy: it received the tokens or only sold them. If you bought through an exchange account, the trade is not on chain.';
// buys an analysis accepts: newer than MAX_AGE, with an hour of margin
export const buysInAge = (buys, now) => buys.filter(b => b.t >= now - MAX_AGE + 3600);
// how long a visitor whose lookups were refused has to wait, in seconds
export const lookupWait = ip => Math.max(LIMITS.lookup.retryIn(ip), LIMITS.lookupDay.retryIn(ip));
function takeLookup(ip) {
  if (!LIMITS.lookup.take(ip)) return false;
  if (!LIMITS.lookupDay.take(ip)) { LIMITS.lookup.untake(ip); return false; }
  return true;
}
function untakeLookup(ip) { LIMITS.lookup.untake(ip); LIMITS.lookupDay.untake(ip); }
// a wallet or token lookup: the visitor's 10 minute and daily allowance, then the server wide hour (each also in
// the shared store when serverless). Answers the refusal itself and returns false, or returns true.
async function lookupGate(res, ip) {
  const tooMany = () => { const wait = lookupWait(ip); res.setHeader('retry-after', String(wait)); fail(res, 429, `Too many lookups from your address. Please wait about ${Math.max(1, Math.ceil(wait / 60))} ${Math.ceil(wait / 60) > 1 ? 'minutes' : 'minute'}.`, { code: 'rate', retryAfter: wait }); return false; };
  if (!takeLookup(ip)) return tooMany();
  if (!LIMITS.lookupAll.take('all')) { untakeLookup(ip); return refuseRate(res, 'The site is busy with lookups right now. Please try again later.', LIMITS.lookupAll.retryIn('all')); }
  const sr = await takeSharedEach([[LIMITS.lookup, ip], [LIMITS.lookupDay, ip], [LIMITS.lookupAll, 'all']]);
  if (sr === LIMITS.lookupAll) return refuseRate(res, 'The site is busy with lookups right now. Please try again later.', sharedRetryIn(sr));
  if (sr) { const wait = sharedRetryIn(sr); return refuseRate(res, `Too many lookups from your address. Please wait ${waitWords(wait)}.`, wait); }
  return true;
}
// Answers of the lookup routes (token list, buy list, peak minute) are kept for 5 minutes, as long as the
// CoinGecko answers under them are cached. Opening one again is served from here and charged as a cheap read,
// never as a lookup, so going back and forth in the picker does not run into the lookup limit.
const LOOKUP_TTL = 300e3, LOOKUP_CACHE_MAX = 1000;
const lookupCache = new Map();
export function cachedLookup(key, now = Date.now()) {
  const e = lookupCache.get(key);
  if (!e) return null;
  if (now - e.at >= LOOKUP_TTL) { lookupCache.delete(key); return null; }
  return e;
}
export function keepLookup(key, code, body, now = Date.now()) {
  lookupCache.delete(key);
  lookupCache.set(key, { at: now, code, body });
  while (lookupCache.size > LOOKUP_CACHE_MAX) lookupCache.delete(lookupCache.keys().next().value);
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 10_000) throw new AppError('too_large', 'Request body too large', 413); }
  let v;
  try { v = body ? JSON.parse(body) : {}; } catch { throw new AppError('bad_json', 'The request body is not valid JSON', 400); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new AppError('bad_json', 'The request body must be a JSON object', 400);
  return v;
}

const budgetGate = res => { if (budgetProblem()) { fail(res, 503, BUDGET_MESSAGE, { code: 'budget' }); return false; } return true; };
// a raw token amount: a whole number above 0 that fits in a u64 (the largest amount a Solana token account holds)
export const U64_MAX = 18446744073709551615n;
export const rawAmount = s => (typeof s === 'string' || typeof s === 'number') && /^\d{1,20}$/.test(String(s)) && BigInt(s) > 0n && BigInt(s) <= U64_MAX ? String(s) : null;
const slippageOf = v => ([100, 300, 500].includes(+v) ? +v : 300);

// The buys sent to the page: the 50 newest, or the 49 newest plus the largest when the largest is older (the page
// picks the largest first). Newest first.
export function buyList(all, largest, max = 50) {
  let list = all.slice(0, max);
  if (largest && !list.includes(largest)) list = [...all.slice(0, max - 1), largest];
  return list.map(b => ({ t: b.t, tx: b.tx, usd: b.usd, tokens: b.tokens, priceUsd: b.priceUsd, pool: b.pool, dex: b.dex, dexes: b.dexes, legs: b.legs }));
}

// The name, symbol and image of a token this server already knows (a result it holds, or a cached CoinGecko
// answer), or null. Never calls anything: a link that was not run yet can still name its token.
export function tokenInfo(mint) {
  const t = knownToken(mint) || cachedTokenInfo(mint);
  return t ? { symbol: cleanText(t.symbol), name: cleanText(t.name), image: t.image || null } : null;
}

// Section: token picker
export async function walletTokens(wallet) {
  const [bal, pnl] = await Promise.all([walletBalances(wallet), walletPnl(wallet)]);
  const { held, bought } = pickerLists(bal, pnl);
  // token images for the first 30 rows the picker shows (ranked by the money spent on them), in one call
  const ranked = [...held, ...bought].filter(t => (t.totalBuyUsd || 0) >= 1).sort((a, b) => (b.totalBuyUsd || 0) - (a.totalBuyUsd || 0));
  const first = [...new Set([...ranked, ...held, ...bought].map(t => t.address))].slice(0, 30);
  if (first.length) {
    const m = await getTokensMulti(first).catch(() => null);
    const img = new Map((m?.data || []).map(d => [d.attributes?.address, d.attributes?.image_url]));
    for (const t of [...held, ...bought]) { const u = img.get(t.address); if (u && u !== 'missing.png') t.image = u; }
  }
  return { wallet, held, bought };
}
// The two lists of the token picker from CoinGecko's balances (A) and profit and loss (B) answers.
export function pickerLists(bal, pnl) {
  const stats = new Map((pnl?.data?.attributes?.token_stats || []).filter(s => isAddress(s.address) && !QUOTES[s.address]).map(s => [s.address, s]));
  const held = [];
  // every token the wallet still holds, whatever its pools hold: a held token is never listed as "bought before"
  const heldSet = new Set();
  for (const b of bal?.data?.attributes?.balances || []) {
    if (b.token_type !== 'spl' || QUOTES[b.address] || !isAddress(b.address)) continue;
    const balance = b.balance != null ? num(b.balance) : (num(b.balance_raw) || 0) / 10 ** (b.decimals || 0);
    if (!(balance > 0)) continue;
    heldSet.add(b.address);
    const s = stats.get(b.address);
    // a token whose pools hold under 1,000 USD shows only when the wallet bought it (a rugged or thin token, the
    // case this site is for), marked "small pools"; one it never bought there is most likely an airdropped spam
    // token. total_reserve_in_usd counts both sides of each pool (the token side too), so it is used only for this
    // filter and that tag, never said as money
    const thin = (num(b.total_reserve_in_usd) || 0) < 1000;
    if (thin && !(s && (+s.total_buy_count || 0) > 0)) continue;
    held.push({ address: b.address, symbol: cleanText(b.symbol), name: cleanText(b.name), decimals: b.decimals, image: null, balance, priceUsd: num(b.price_usd), valueUsd: num(b.value_usd), buyCount: s ? s.total_buy_count : null, sellCount: s ? s.total_sell_count : null, totalBuyUsd: s ? num(s.total_buy_usd) : null, ...(thin ? { thin: true } : {}) });
  }
  held.sort((a, b) => (!!a.thin - !!b.thin) || (b.valueUsd || 0) - (a.valueUsd || 0));
  const bought = [...stats.values()].filter(s => !heldSet.has(s.address) && (+s.total_buy_count || 0) > 0)
    .sort((a, b) => (num(b.total_buy_usd) || 0) - (num(a.total_buy_usd) || 0))
    .map(s => ({ address: s.address, symbol: cleanText(s.symbol), name: cleanText(s.name), decimals: s.decimals, image: null, buyCount: s.total_buy_count, sellCount: s.total_sell_count, totalBuyUsd: num(s.total_buy_usd), totalSellUsd: num(s.total_sell_usd), realizedPnlUsd: num(s.realized_pnl_usd) }));
  return { held, bought };
}

// Section: handler
let streams = 0;
const MAX_STREAMS = 300;
const streamsByIp = new Map();

async function handle(req, res) {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return fail(res, 400, 'Bad request'); }
  const p = url.pathname;
  const ip = clientIp(req);
  const q = k => url.searchParams.get(k);

  // Solana Actions: CORS for any origin, version headers, OPTIONS answered
  if (p === '/actions.json' || p.startsWith('/api/actions/')) return handleActions(req, res, p, url, ip);
  if (!hostOk(req)) return send(res, 421, 'This server does not answer for that host name.', { type: 'text/plain' });
  // the API spends this server's CoinGecko, Solana and Jupiter budget, so a page on another site must not be
  // able to make its visitors' browsers call it (an img tag or a no-cors fetch). The share card stays open to
  // all, since it is meant to be shown elsewhere.
  if (p.startsWith('/api/') && !/^\/api\/card\//.test(p) && p !== '/api/health' && !apiCallerOk(req)) return fail(res, 403, 'This API answers this site only.', { code: 'cross_site' });

  if (p === '/api/health') {
    // the budget counters only for a request made on this machine (and never behind a proxy, where every
    // request comes from the proxy), or one that sends HEALTH_TOKEN in x-health-token: the public answer must
    // not show how close the shared key is to its caps
    if (!isLocalRequest(req) && !healthTokenOk(req.headers['x-health-token'])) return send(res, 200, { ok: true });
    await freshUsage(0);
    const u = getUsage();
    return send(res, 200, { ok: true, cgCallsUsed: u.total, cgCallsThisMonth: u.cg, cgCallsToday: u.cgDay, cgDailyCap: config.cgDailyCap, cgMonthlyCap: config.cgMonthlyCap, cgBudget: config.cgLifetimeCap, cgBudgetLeft: Math.max(0, config.cgLifetimeCap - u.total), helius: rpcMode() === 'helius', rpc: rpcMode(), cohortCap: config.cohortCap, coingeckoKey: !!config.cgKey, serverless: config.serverless, shared: sharedKind(), instance: INSTANCE, ...(sharedOn() ? { sharedUsage: usageState() } : {}) });
  }
  // serverless: the CoinGecko caps are checked against the shared counters, read again every few seconds
  if (sharedOn() && p.startsWith('/api/') && !/^\/api\/(card|img|tx)\b/.test(p)) await freshUsage();
  if (p === '/api/examples') {
    if (!LIMITS.read.take(ip)) return fail(res, 429, 'Too many requests. Please wait a minute.', { code: 'rate' });
    return send(res, 200, loadExamples().map(e => ({ ...e.card, id: e.result.id, asOf: e.result.asOf, youFate: e.result.you?.fate ?? null, youResult: e.result.you?.exitMultiple ?? null })));
  }

  let m = p.match(/^\/api\/wallet\/([^/]+)\/(tokens|buys)$/);
  if (m) {
    if (req.method !== 'GET') return fail(res, 405, 'Use GET');
    const wallet = m[1];
    if (!isPubkey(wallet)) return fail(res, 400, 'That is not a Solana wallet address.', { code: 'bad_wallet' });
    const mint = m[2] === 'buys' ? q('mint') : null;
    if (m[2] === 'buys' && !isPubkey(mint)) return fail(res, 400, 'That is not a Solana token address.', { code: 'bad_mint' });
    const lkey = m[2] === 'tokens' ? `tokens:${wallet}` : `buys:${wallet}:${mint}`;
    const hit = cachedLookup(lkey);
    if (hit) {
      if (!LIMITS.read.take(ip)) return fail(res, 429, 'Too many requests. Please wait a minute.', { code: 'rate' });
      return send(res, hit.code, hit.body);
    }
    // a finished answer is kept (see cachedLookup); a 4xx about the input or the wallet's trades is kept too
    const answer = (code, body) => { keepLookup(lkey, code, body); return send(res, code, body); };
    // a token address pasted as a wallet: said so (the page offers "Who bought the top" for it), for one Solana
    // read and no CoinGecko call or lookup slot. A read that fails goes on as a wallet lookup.
    if (m[2] === 'tokens' && LIMITS.read.take(ip) && await isMintAccount(wallet).catch(() => false)) {
      return answer(200, { wallet, held: [], bought: [], empty: true, isMint: true, token: tokenInfo(wallet) });
    }
    if (!(await lookupGate(res, ip))) return;
    if (!budgetGate(res)) return;
    if (m[2] === 'tokens') {
      const out = await walletTokens(wallet);
      // a wallet with nothing on record is a normal answer, not an error (the page shows its empty state)
      if (!out.held.length && !out.bought.length) out.empty = true;
      return answer(200, out);
    }
    const pnl = await walletPnl(wallet).catch(() => null);
    const stats = pnl?.data?.attributes?.token_stats || null;
    const row = (stats || []).find(s => s.address === mint);
    // CoinGecko says this wallet traded the token but never bought it (received it): nothing to walk back for
    if (row && row.total_buy_count != null && +row.total_buy_count === 0) return answer(404, { error: NO_BUY_ON_RECORD, code: 'no_buys' });
    const expected = row ? +row.total_buy_count || null : null;
    const nowS = config.fixedNow || nowSec();
    // no PnL row in a list that is not cut off: the wallet likely never traded it, so read one rolling 30 day
    // window ending now (one call), and the answer names that span
    const short = !row && stats && stats.length < 100;
    const windows = short ? [rollingWindow(nowS)] : null;
    // at most 8 pages of trades per lookup, whatever the wallet's history
    const fb = await findBuys(wallet, mint, { expected, windows, maxPagesTotal: 8, now: nowS });
    // one row per transaction (the pool legs of a routed swap are summed), so the largest is the largest swap
    if (!fb.buys.length) return answer(404, { error: noBuysMessage(fb.oldest, nowS, { pnlListed: !!row }), code: 'no_buys', searchedFrom: fb.oldest });
    // the search can reach a little past 180 days (its oldest window is whole), but an analysis refuses those
    // buys: they are never listed or picked (an hour of margin for the time it takes to choose)
    const recent = buysInAge(fb.buys, config.fixedNow || nowSec());
    if (!recent.length) return answer(404, { error: MESSAGES.too_old, code: 'too_old' });
    const largest = recent.slice().sort((a, b) => (b.usd || 0) - (a.usd || 0) || b.t - a.t)[0];
    const buys = buyList(recent, largest);
    // the token's name from the PnL row already read (no extra call)
    const token = row ? { symbol: cleanText(row.symbol), name: cleanText(row.name), image: row.image_url && row.image_url !== 'missing.png' ? row.image_url : null } : null;
    return answer(200, { wallet, mint, token, buys, expected, legs: fb.legs, found: recent.length, tooOld: fb.buys.length - recent.length, defaultTx: largest.tx, searchedFrom: fb.oldest, capped: !!fb.capped });
  }

  m = p.match(/^\/api\/token\/([^/]+)\/peak$/);
  if (m) {
    if (req.method !== 'GET') return fail(res, 405, 'Use GET');
    const mint = m[1];
    if (!isPubkey(mint)) return fail(res, 400, 'That is not a Solana token address.', { code: 'bad_mint' });
    const lkey = `peak:${mint}`;
    const hit = cachedLookup(lkey);
    if (hit) {
      if (!LIMITS.read.take(ip)) return fail(res, 429, 'Too many requests. Please wait a minute.', { code: 'rate' });
      return send(res, hit.code, hit.body);
    }
    const answer = (code, body) => { keepLookup(lkey, code, body); return send(res, code, body); };
    if (!(await lookupGate(res, ip))) return;
    if (!budgetGate(res)) return;
    const out = await peakMinute(mint, { now: config.fixedNow || nowSec() });
    if (out.notTracked) return answer(404, { error: MESSAGES.not_tracked, code: 'not_tracked' });
    if (out.none) return answer(404, { error: 'CoinGecko has no traded price candles for this token in the last 180 days, so there is no top to look at.', code: 'no_candles' });
    return answer(200, out);
  }

  if (p === '/api/analyze') {
    if (req.method !== 'POST') return fail(res, 405, 'Use POST');
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return fail(res, 415, 'Send the request as JSON');
    if (!sameSite(req)) return fail(res, 403, 'Analyses can only be started from this site');
    const body = await readJson(req);
    const inp = normalizeInput(body);
    if (inp.wallet && !isPubkey(inp.wallet)) return fail(res, 400, 'That is not a Solana wallet address.', { code: 'bad_wallet' });
    if (!isPubkey(inp.mint)) return fail(res, 400, 'That is not a Solana token address.', { code: 'bad_mint' });
    if (inp.buyTx && !isTxSignature(inp.buyTx)) return fail(res, 400, 'That is not a Solana transaction signature.', { code: 'bad_tx' });
    if (!inp.wallet && inp.minute == null) return fail(res, 400, MESSAGES.need_minute, { code: 'need_minute' });
    if (body.window != null && ![60, 300, 900].includes(+body.window)) return fail(res, 400, 'The window must be 60, 300 or 900 seconds', { code: 'bad_window' });
    const nowS = config.fixedNow || nowSec();
    if (inp.minute != null && inp.minute > nowS - 60) return fail(res, 400, 'That minute is in the future or has not finished yet.', { code: 'bad_minute' });
    // the demo examples are served from their snapshot (matched by input, whatever COHORT_CAP is set);
    // { refresh: true } runs them again on live data
    const ex = exampleFor(inp);
    if (ex && !body.refresh) return send(res, 200, { id: ex.id, done: true, example: true });
    const id = resultId(inp);
    if (getJob(id) && (getJob(id).status === 'queued' || getJob(id).status === 'running')) return send(res, 202, { id, done: false, token: tokenInfo(inp.mint) });
    // serverless: a result made on another instance, or the same analysis running there right now
    await warmResult(id);
    if (sharedOn() && !body.peek) { const rj = await remoteJob(id); if (rj && rj.status === 'running') return send(res, 202, { id, done: false, token: tokenInfo(inp.mint) }); }
    // a stored result opens as it is (the page shows its "as of" time and a refresh button); a refresh runs
    // again only when the stored one is older than 10 minutes
    let ready = storedResult(id);
    // serverless: before a refresh pays for a new run, the shared store may hold a run made on another instance
    // in the last 10 minutes (this instance may still hold an older copy, or only an example's snapshot)
    if (sharedOn() && body.refresh && !body.peek && ready && nowS - ready.asOf >= 600) { await warmResult(id, { force: true }); ready = storedResult(id); }
    if (ready && (!body.refresh || nowS - ready.asOf < 600)) return send(res, 200, { id, done: true, stored: true });
    // the age limit is for new analyses only: examples and stored results above open whatever their age
    if (inp.minute != null && inp.minute < nowS - MAX_AGE) return fail(res, 400, MESSAGES.too_old, { code: 'too_old' });
    // { peek: true } (a shared link opened cold) never starts a paid analysis: the page asks for a click first
    if (body.peek) return send(res, 200, { id, done: false, needsRun: true, token: tokenInfo(inp.mint) });
    // no CoinGecko key (a fresh clone): refuse at once, before any rate limit slot or queued job
    if (!config.cgKey && !config.fixtures) return fail(res, 503, NOKEY_MESSAGE, { code: 'nokey' });
    if (!budgetGate(res)) return;
    if (lineFull()) return fail(res, 503, 'Several analyses are already waiting. Please try again in a minute.', { code: 'busy' });
    // the per visitor limit first, so refused requests never use up the server wide slots. Every refusal says how
    // long to wait (retryAfter, and a retry-after header), so the page can say it and lock its Try again button.
    const refuse = (w, key, shared = false) => {
      const wait = Math.max(1, shared ? sharedRetryIn(w) : w.retryIn(key));
      res.setHeader('retry-after', String(wait));
      return fail(res, 429, analysisLimitWords(w === LIMITS.analysesAll ? 'all' : w === LIMITS.analysesIpDay ? 'day' : 'hour', wait), { code: 'rate', retryAfter: wait });
    };
    if (!LIMITS.analysesIp.take(ip)) return refuse(LIMITS.analysesIp, ip);
    if (!LIMITS.analysesIpDay.take(ip)) { LIMITS.analysesIp.untake(ip); return refuse(LIMITS.analysesIpDay, ip); }
    if (!LIMITS.analysesAll.take('all')) { LIMITS.analysesIp.untake(ip); LIMITS.analysesIpDay.untake(ip); return refuse(LIMITS.analysesAll, 'all'); }
    const sr = await takeSharedEach([[LIMITS.analysesIp, ip], [LIMITS.analysesIpDay, ip], [LIMITS.analysesAll, 'all']]);
    if (sr) return refuse(sr, sr === LIMITS.analysesAll ? 'all' : ip, true);
    const r = startAnalysis(inp);
    return send(res, r.done ? 200 : 202, { id: r.id, done: r.done, ...(r.done ? {} : { token: tokenInfo(inp.mint) }) });
  }
  m = p.match(/^\/api\/analyze\/([0-9a-f]{20})\/pulse$/);
  if (m) {
    if (req.method !== 'GET') return fail(res, 405, 'Use GET');
    // ?example=1 checks the saved example, not a live refresh stored under the same id
    if (q('example') !== '1') await warmResult(m[1]);
    const r = (q('example') === '1' && getExample(m[1])) || getResult(m[1]);
    if (!r || !r.crowd) return fail(res, 404, 'This analysis is not known on this server.', { code: 'unknown' });
    const pulsePairs = [[LIMITS.pulse, ip], [LIMITS.pulseIpDay, ip], [LIMITS.pulseAll, 'all']];
    const prLocal = takeEach(pulsePairs);
    const pr = prLocal || await takeSharedEach(pulsePairs);
    if (pr) { const wait = refusedWait(pr, pr === LIMITS.pulseAll ? 'all' : ip, !prLocal); return refuseRate(res, pr === LIMITS.pulseAll ? 'The site is busy with check-ins right now. Please try again later.' : `Too many check-ins. Please wait ${waitWords(wait)}.`, wait); }
    try { return send(res, 200, await pulseFor(r, { now: config.fixedNow || nowSec(), solPrice: await solPrice() })); }
    catch (e) { if (e.code === 'rpc') return fail(res, e.status || 503, e.message, { code: 'rpc' }); throw e; }
  }
  m = p.match(/^\/api\/analyze\/([0-9a-f]{20})(\/events)?$/);
  if (m) {
    const id = m[1];
    const job = getJob(id);
    if (!m[2]) {
      if (!LIMITS.read.take(ip)) return fail(res, 429, 'Too many requests. Please wait a minute.', { code: 'rate' });
      // ?example=1 asks for the saved example, not a live refresh stored under the same id
      const ex = q('example') === '1' ? getExample(id) : null;
      if (ex) return send(res, 200, asServed(ex, { example: true }));
      // a run of the same id that is still going wins over an older stored result
      if (job && (job.status === 'queued' || job.status === 'running')) return send(res, 202, { id, done: false, status: job.status });
      await warmResult(id);
      const r = getResult(id);
      // serverless: an example's snapshot, or a result saved a while ago, may be being run again on another
      // instance right now (a refresh): the page then follows that run instead of opening the older copy
      if (r && !job && sharedOn() && (isSnapshot(id, r) || nowSec() - (r.asOf || 0) > SAVED_AFTER)) {
        const rj = await remoteJob(id);
        if (rj && rj.status === 'running') return send(res, 202, { id, done: false, status: 'running' });
      }
      if (r) return send(res, 200, asServed(r));
      if (job && job.status === 'error') return send(res, job.error.status || 502, job.error);
      // serverless: the analysis may be running (or have failed) on another instance
      const rj = !job ? await remoteJob(id) : null;
      if (rj && rj.status === 'running') return send(res, 202, { id, done: false, status: 'running' });
      if (rj && rj.status === 'error' && rj.error) return send(res, rj.error.status || 502, rj.error);
      return fail(res, 404, 'This analysis is not known. Results are kept on this server once they finish.', { code: 'unknown' });
    }
    if (streams >= MAX_STREAMS) return fail(res, 503, 'Too many open progress streams');
    if ((streamsByIp.get(ip) || 0) >= config.streamsPerIp) return fail(res, 429, 'Too many open progress streams from this address.', { code: 'rate' });
    if (!LIMITS.read.take(ip)) return fail(res, 429, 'Too many requests. Please wait a minute.', { code: 'rate' });
    if (!job) await warmResult(id);
    const result = !job ? getResult(id) : null;
    // serverless: the analysis runs on another instance; this stream waits for its result in the shared store.
    // A run there wins over a stored copy here: a refresh of an example (whose snapshot is always "stored") or of
    // a saved result streams the new result, never the older copy. A failed run there is sent as the stream's
    // error when no copy is held, or when the copy is older than the failure.
    const rj = !job && sharedOn() ? await remoteJob(id) : null;
    if (rj && (rj.status === 'running' || !result || (rj.at || 0) / 1000 > (result.asOf || 0))) return followRemote(req, res, id, ip, rj, { stale: result });
    if (!job && !result) return fail(res, 404, 'This analysis is not known.', { code: 'unknown' });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no', ...SECURITY });
    const write = e => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`);
    if (!job) { write({ type: 'done', data: asServed(result) }); return res.end(); }
    job.log.forEach(write);
    if (job.status === 'done' || job.status === 'error') return res.end();
    streams++;
    streamsByIp.set(ip, (streamsByIp.get(ip) || 0) + 1);
    const on = e => { write(e); if (e.type === 'done' || e.type === 'error') res.end(); };
    job.ev.on('event', on);
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    res.on('close', () => {
      streams--;
      const n = (streamsByIp.get(ip) || 1) - 1;
      if (n > 0) streamsByIp.set(ip, n); else streamsByIp.delete(ip);
      job.ev.off('event', on); clearInterval(ping);
    });
    return;
  }

  if (p === '/api/queue') {
    const mint = q('mint'), wallet = q('wallet') || null, amount = q('amount');
    if (!isPubkey(mint)) return fail(res, 400, 'That is not a Solana token address.', { code: 'bad_mint' });
    if (wallet && !isPubkey(wallet)) return fail(res, 400, 'That is not a Solana wallet address.', { code: 'bad_wallet' });
    if (amount != null && !rawAmount(amount)) return fail(res, 400, 'The amount must be a whole number of the smallest token unit', { code: 'bad_amount' });
    const queuePairs = [[LIMITS.queue, ip], [LIMITS.queueIpHour, ip], [LIMITS.queueIpDay, ip], [LIMITS.queueAll, 'all']];
    const qrLocal = takeEach(queuePairs);
    const qr = qrLocal || await takeSharedEach(queuePairs);
    if (qr) { const wait = refusedWait(qr, qr === LIMITS.queueAll ? 'all' : ip, !qrLocal); return refuseRate(res, qr === LIMITS.queueAll ? 'The site is busy with queue checks right now. Please try again later.' : `Too many queue checks. Please wait ${waitWords(wait)}.`, wait); }
    if (!budgetGate(res)) return;
    return send(res, 200, await queueFor(mint, wallet, amount));
  }

  if (p === '/api/quote') {
    const mint = q('mint'), amount = rawAmount(q('amount'));
    if (!isPubkey(mint)) return fail(res, 400, 'That is not a Solana token address.', { code: 'bad_mint' });
    if (!amount) return fail(res, 400, 'The amount must be a whole number of the smallest token unit', { code: 'bad_amount' });
    if (!LIMITS.quote.take(ip)) return fail(res, 429, 'Too many quotes. Please wait a minute.', { code: 'rate' });
    if (!LIMITS.quoteAll.take('all')) { LIMITS.quote.untake(ip); return fail(res, 429, 'The site is busy with quotes right now. Please try again in a minute.', { code: 'rate' }); }
    const slip = slippageOf(q('slippageBps'));
    try {
      const qt = await rawQuote(mint, amount, { slippageBps: slip });
      const s = quoteSummary(qt);
      const solUsd = await solPrice();
      return send(res, 200, { outSol: s.outSol, outUsd: solUsd ? s.outSol * solUsd : null, minOutSol: s.minOutSol, minOutUsd: solUsd ? s.minOutSol * solUsd : null, priceImpactPct: s.priceImpactPct, route: s.route, inAmount: s.inAmount, slippageBps: slip, estimate: false, quotedAt: quoteTime(qt), serverTime: Date.now() });
    } catch (e) {
      // Jupiter could not read the request (an amount it cannot parse): a bad request, never "did not answer"
      if (e && e.badRequest) return fail(res, 400, 'The amount must be a whole number of the smallest token unit', { code: 'bad_amount' });
      if (!budgetGate(res)) return;
      // the pool estimate costs CoinGecko calls, so it has its own server wide limit
      const fbPairs = [[LIMITS.quoteFallbackIp, ip], [LIMITS.quoteFallbackIpDay, ip], [LIMITS.quoteFallback, 'all']];
      if (takeEach(fbPairs) || await takeSharedEach(fbPairs)) return fail(res, 503, e instanceof NoRoute ? 'Jupiter found no route for this sale right now, and we cannot estimate it at the moment. Please try again later.' : 'Jupiter did not answer. Please try again in a minute.', { code: 'no_quote' });
      const tok = await getToken(mint).catch(() => null);
      const decimals = num(tok?.data?.attributes?.decimals);
      if (decimals == null) return fail(res, 404, MESSAGES.not_tracked, { code: 'not_tracked' });
      const P = await loadPoolsPublic(mint, tok, { now: config.fixedNow || nowSec() });
      const v = await sellNow(mint, amount, decimals, { pools: P.pools, solUsd: P.solUsd, poolsOk: P.ok, quote: async () => { throw e; } });
      if (v.unknown) return fail(res, 503, e instanceof NoRoute ? 'Jupiter found no route for this sale right now, and we could not estimate it from the pools. Please try again later.' : 'Jupiter did not answer and we could not estimate the sale from the pools. Please try again in a minute.', { code: 'no_quote' });
      if (v.noMoney) return send(res, 200, { outSol: 0, outUsd: 0, minOutSol: 0, priceImpactPct: null, route: [], estimate: true, noMoney: true, message: 'There is no money left in any pool for this token. Right now it cannot be sold for anything.' });
      return send(res, 200, { outSol: v.sol, outUsd: v.usd, minOutSol: null, priceImpactPct: null, route: [], estimate: true, ...(v.capped ? { atMost: true } : {}), noRoute: e instanceof NoRoute, message: estimateWords(v) });
    }
  }

  if (p === '/api/swap') {
    if (req.method !== 'POST') return fail(res, 405, 'Use POST');
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return fail(res, 415, 'Send the request as JSON');
    if (!sameSite(req)) return fail(res, 403, 'Swaps can only be built from this site');
    if (!LIMITS.swap.take(ip)) return fail(res, 429, 'Too many requests. Please wait a minute.', { code: 'rate' });
    if (!LIMITS.swapAll.take('all')) { LIMITS.swap.untake(ip); return fail(res, 429, 'The site is busy building sales right now. Please try again in a minute.', { code: 'rate' }); }
    const body = await readJson(req);
    const mint = String(body.mint || ''), wallet = String(body.wallet || ''), amount = rawAmount(body.amount), slip = slippageOf(body.slippageBps);
    if (!isPubkey(mint)) return fail(res, 400, 'That is not a Solana token address.', { code: 'bad_mint' });
    if (!isPubkey(wallet)) return fail(res, 400, 'That is not a Solana wallet address.', { code: 'bad_wallet' });
    if (!amount) return fail(res, 400, 'The amount must be a whole number of the smallest token unit', { code: 'bad_amount' });
    // the amount comes from the chain balance, never from trades
    const mi = await getMint(mint);
    if (!mi) return fail(res, 400, 'That is not a token mint we can read', { code: 'bad_mint' });
    const bal = await balances([wallet], mint, mi.program);
    const have = BigInt(bal.get(wallet)?.raw || '0');
    if (BigInt(amount) > have) return fail(res, 400, 'That is more than this wallet holds in its main token account.', { code: 'too_much', balanceRaw: have.toString() });
    let qt;
    try { qt = await rawQuote(mint, amount, { slippageBps: slip }); }
    catch (e) { return fail(res, 409, e instanceof NoRoute ? 'Jupiter found no route for this sale right now.' : 'Jupiter did not answer. Please try again.', { code: 'no_route' }); }
    const built = await swapTx(qt, wallet);
    // never hand the browser a transaction that is not paid by and signed for the analysed wallet
    const keys = decodeTxKeys(built.swapTransaction);
    if (keys.feePayer !== wallet) return fail(res, 502, 'The swap that came back is not for this wallet, so we stopped.', { code: 'bad_tx' });
    return send(res, 200, { transaction: built.swapTransaction, lastValidBlockHeight: built.lastValidBlockHeight, simulationError: built.simulationError, quote: { ...quoteSummary(qt), quotedAt: quoteTime(qt) } });
  }

  m = p.match(/^\/api\/tx\/([^/]+)$/);
  if (m) {
    if (!isTxSignature(m[1])) return fail(res, 400, 'That is not a Solana transaction signature.', { code: 'bad_tx' });
    if (!LIMITS.tx.take(ip)) return fail(res, 429, 'Too many status checks. Please wait a minute.', { code: 'rate' });
    if (!LIMITS.txAll.take('all')) { LIMITS.tx.untake(ip); return fail(res, 429, 'The site is busy with status checks right now. Please try again in a minute.', { code: 'rate' }); }
    return send(res, 200, await txStatus(m[1]));
  }

  m = p.match(/^\/api\/card\/([0-9a-f]{20}|default)\.svg$/);
  if (m) {
    if (!LIMITS.card.take(ip)) return send(res, 429, 'Too many requests. Please wait a minute.', { type: 'text/plain', headers: { 'retry-after': '60' } });
    if (m[1] === 'default') return send(res, 200, defaultCardSvg(), { type: 'image/svg+xml', headers: { 'cache-control': 'public, max-age=3600', 'access-control-allow-origin': '*', 'content-security-policy': CARD_CSP } });
    await warmResult(m[1]);
    const r = getResult(m[1]);
    if (!r) return send(res, 404, defaultCardSvg(), { type: 'image/svg+xml', headers: { 'content-security-policy': CARD_CSP } });
    return send(res, 200, cardSvg(r), { type: 'image/svg+xml', headers: { 'cache-control': 'public, max-age=600', 'access-control-allow-origin': '*', 'content-security-policy': CARD_CSP } });
  }

  if (p === '/api/img') return imgProxy(res, q('url'), ip);

  if (p.startsWith('/api/')) return fail(res, 404, 'Not found');
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { type: 'text/plain' });

  // static files; any other path without an extension serves the single page app: with 200 for the routes it
  // knows, and with 404 (the page then shows its own "does not exist" view) for any other path
  // /index.html is the page itself: it gets the same absolute share links as /, never the raw file
  if (p === '/' || p === '/index.html' || !path.extname(p)) {
    let html;
    try { html = await routeHtml(p, url); } catch { return send(res, 500, 'The page could not be read', { type: 'text/plain' }); }
    res.writeHead(spaRoute(p) || p === '/index.html' ? 200 : 404, { 'content-type': TYPES['.html'], 'cache-control': 'no-cache', ...SECURITY });
    return res.end(req.method === 'HEAD' ? undefined : html);
  }
  let rel;
  try { rel = decodeURIComponent(p.slice(1)); } catch { return send(res, 400, 'Bad request', { type: 'text/plain' }); }
  const file = path.normalize(path.join(PUBLIC, rel));
  let st = null;
  try { st = file.startsWith(PUBLIC + path.sep) ? fs.statSync(file) : null; } catch { st = null; }
  if (!st || !st.isFile()) return send(res, 404, 'Not found', { type: 'text/plain' });
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', ...SECURITY });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

// the paths the page's router knows (public/app.js route())
export const spaRoute = p => {
  const x = p.replace(/\/+$/, '') || '/';
  return x === '/' || x === '/how' || x === '/top' || /^\/r\/[^/]+\/[^/]+\/\d{9,11}$/.test(x);
};
// index.html with absolute share image URLs (social crawlers do not resolve relative ones), from PUBLIC_ORIGIN
let pageCache = null;
export function pageHtml() {
  const file = path.join(PUBLIC, 'index.html');
  const mtime = fs.statSync(file).mtimeMs;
  if (pageCache && pageCache.mtime === mtime) return pageCache.html;
  const html = fs.readFileSync(file, 'utf8').replace(/(<meta (?:property|name)="(?:og|twitter):image" content=")\/(?!\/)/g, `$1${config.publicOrigin}/`);
  pageCache = { mtime, html };
  return html;
}
const escAttr = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// The page with the meta tags of one route. Social crawlers do not run JavaScript, so a crowd link (/r/...) with
// a known result gets that crowd's title and description in the HTML itself, and every known route gets og:url,
// its canonical link. The share image stays the PNG (X does not take SVG there).
export function withMeta(html, { title, description, url } = {}) {
  let out = html;
  if (title) {
    out = out.replace(/<title>[^<]*<\/title>/, `<title>${escAttr(title)}</title>`)
      .replace(/(<meta (?:property="og:title"|name="twitter:title") content=")[^"]*"/g, `$1${escAttr(title)}"`);
  }
  if (description) out = out.replace(/(<meta (?:name="description"|property="og:description"|name="twitter:description") content=")[^"]*"/g, `$1${escAttr(description)}"`);
  if (url) out = out.replace(/(<meta property="og:site_name"[^>]*>)/, `$1\n<meta property="og:url" content="${escAttr(url)}">`);
  return out;
}
// title and description for a crowd from its result: the headline's first whole sentences (about 220 characters
// at most), written as of the result's own time, since a link preview is read long after
export function crowdMeta(r) {
  const sym = r.token?.symbol || 'this token';
  const parts = headline(r, { savedAt: r.asOf }).parts;
  let description = '';
  for (const p of parts) { if (description && (description + ' ' + p).length > 220) break; description = description ? description + ' ' + p : p; }
  return { title: `${sym} crowd: Bought With You`, description: `${description} Data from CoinGecko.`.trim() };
}
// title and description for a crowd link that was not run yet: what it would show, the token by name when this
// server knows it (never by a new call), the wallet in full and the minute in UTC
export function unrunMeta(inp) {
  const t = tokenInfo(inp.mint);
  const sym = t && t.symbol ? t.symbol : null;
  const span = inp.window === 60 ? 'minute' : `${inp.window / 60} minutes`;
  const when = fmtUtc(inp.minute);
  return inp.wallet
    ? { title: `${sym ? sym + ' crowd' : 'Crowd'} for one buy: Bought With You`, description: `Who bought ${sym || 'this token'} in the same ${span} as wallet ${inp.wallet} (${when}), and what they did next. Data from CoinGecko.` }
    : { title: `${sym ? sym + ' crowd' : 'Crowd'} for one minute: Bought With You`, description: `Who bought ${sym || 'this token'} in the ${span} from ${when}, and what they did next. Data from CoinGecko.` };
}
// /r/<wallet or "token">/<mint>/<minute> with ?w= and ?tx=, to the analysis input the page would ask for
export function crowdInput(p, url) {
  const m = /^\/r\/([^/]+)\/([^/]+)\/(\d{9,11})\/?$/.exec(p);
  if (!m) return null;
  const wallet = m[1] === 'token' ? null : m[1];
  if ((wallet && !isPubkey(wallet)) || !isPubkey(m[2])) return null;
  const w = [60, 300, 900].includes(+url.searchParams.get('w')) ? +url.searchParams.get('w') : 60;
  const tx = wallet && isTxSignature(url.searchParams.get('tx')) ? url.searchParams.get('tx') : null;
  return { wallet, mint: m[2], buyTx: tx, minute: Math.floor(+m[3] / 60) * 60, window: w, cap: config.cohortCap };
}
const META_LIMIT = new Window(60e3, 60);
async function routeHtml(p, url) {
  const html = pageHtml();
  const x = p.replace(/\/+$/, '') || '/';
  if (x === '/' || x === '/index.html' || x === '/how' || x === '/top') return withMeta(html, { url: config.publicOrigin + (x === '/index.html' ? '/' : x) });
  const inp = crowdInput(p, url);
  if (!inp) return html;
  const canonical = `${config.publicOrigin}/r/${inp.wallet || 'token'}/${inp.mint}/${inp.minute}?w=${inp.window}${inp.buyTx ? `&tx=${inp.buyTx}` : ''}`;
  let r = null;
  try {
    r = exampleFor(inp);
    // a crawler or a visitor opening many links only gets the plain page past the limit (no store reads)
    if (!r && META_LIMIT.take('all')) { const id = resultId(inp); await warmResult(id); r = getResult(id); }
  } catch { r = null; }
  return withMeta(html, { ...(r && r.crowd && r.token ? crowdMeta(r) : unrunMeta(inp)), url: canonical });
}

let solCache = null;
// SOL in USD for quotes: CoinGecko's SOL price, only while it is fresh
async function solPrice() {
  if (solCache && Date.now() - solCache.at < 60e3) return solCache.v;
  const { getSolPrice } = await import('./coingecko.mjs');
  const sp = budgetProblem() ? null : await getSolPrice({ now: config.fixedNow || nowSec() }).catch(() => null);
  const v = sp && sp.fresh ? sp.usd : null;
  solCache = { at: Date.now(), v };
  return v;
}

export async function queueFor(mint, wallet, amount) {
  const tok = await getToken(mint).catch(e => { if (e instanceof CgError && e.status === 404) throw new AppError('not_tracked', MESSAGES.not_tracked, 404); throw e; });
  const ta = tok?.data?.attributes;
  if (!ta) throw new AppError('not_tracked', MESSAGES.not_tracked, 404);
  const decimals = num(ta.decimals) ?? 6, priceUsd = num(ta.price_usd) || 0;
  const P = await loadPoolsPublic(mint, tok, { now: config.fixedNow || nowSec() });
  if (!P.pools.length) return { hidden: 'This token has no SOL, USDC or USDT pool, so there is no exit queue to show.' };
  let userRaw = amount || null;
  if (!userRaw && wallet) {
    const mi = await getMint(mint).catch(() => null);
    if (mi) { const b = await balances([wallet], mint, mi.program).catch(() => null); userRaw = b?.get(wallet)?.raw || null; }
  }
  let th;
  try { th = await getTopHolders(mint); }
  catch (e) {
    if (e instanceof CgError && e.code === 'budget') throw e;
    // a 404 is CoinGecko saying it has no list; anything else (a timeout, retries used up) is not known
    if (!(e instanceof CgError && e.status === 404)) return { hidden: 'The holder list could not be read right now.' };
    th = null;
  }
  if (!th?.data?.attributes?.holders?.length) return { hidden: 'CoinGecko has no holder list for this token yet.' };
  const out = await buildQueue(th, { mint, priceUsd, decimals, pools: P.pools, poolAddresses: P.poolAddresses, user: wallet, userRaw, solUsd: P.solUsd, poolsOk: P.ok });
  out.sentence = queueSentence(out, cleanText(ta.symbol));
  out.token = { address: mint, symbol: cleanText(ta.symbol), decimals, priceUsd };
  out.solUsd = P.solUsd;
  return out;
}

// Section: image proxy (token images for the share card canvas without tainting it)
const IMG_HOSTS = new Set(['assets.geckoterminal.com', 'coin-images.coingecko.com']);
const IMG_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const IMG_MAX = 2_000_000;
// The body read piece by piece and given up past `max` bytes (null), so a large answer is never held in memory.
export async function readCapped(r, max) {
  if (!r.body || !r.body.getReader) { const b = Buffer.from(await r.arrayBuffer()); return b.length > max ? null : b; }
  const reader = r.body.getReader(), parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { reader.cancel().catch(() => {}); return null; }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}
async function imgProxy(res, raw, ip) {
  let u;
  try { u = new URL(String(raw || '')); } catch { return fail(res, 400, 'Bad image address'); }
  if (u.protocol !== 'https:' || !IMG_HOSTS.has(u.hostname) || u.username || u.password || u.port) return fail(res, 400, 'Images are only proxied from CoinGecko hosts');
  if (!LIMITS.img.take(ip)) return fail(res, 429, 'Too many image requests');
  // the query and fragment never change the picture (CoinGecko adds a version number), so they are dropped:
  // one file per image, however many variants of its address are asked for
  const src = u.origin + u.pathname;
  const key = crypto.createHash('sha1').update(src).digest('hex');
  const file = path.join(dirs.img, key);
  try {
    const meta = JSON.parse(fs.readFileSync(file + '.json', 'utf8'));
    if (Date.now() - meta.at < 86400e3) return send(res, 200, fs.readFileSync(file), { type: meta.type, headers: { 'cache-control': 'public, max-age=86400' } });
  } catch { /* not cached */ }
  if (!LIMITS.imgAll.take('all')) { LIMITS.img.untake(ip); return fail(res, 429, 'Too many image requests'); }
  let r;
  try { r = await fetch(src, { redirect: 'error', signal: AbortSignal.timeout(6000) }); } catch { return fail(res, 502, 'The image could not be loaded'); }
  const type = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!r.ok || !IMG_TYPES.has(type)) return fail(res, 502, 'The image could not be loaded');
  if (+r.headers.get('content-length') > IMG_MAX) return fail(res, 502, 'The image is too large');
  let buf;
  try { buf = await readCapped(r, IMG_MAX); } catch { return fail(res, 502, 'The image could not be loaded'); }
  if (!buf) return fail(res, 502, 'The image is too large');
  try { fs.writeFileSync(file, buf); fs.writeFileSync(file + '.json', JSON.stringify({ at: Date.now(), type })); } catch { /* cache is optional */ }
  return send(res, 200, buf, { type, headers: { 'cache-control': 'public, max-age=86400' } });
}

// Section: Solana Actions
async function handleActions(req, res, p, url, ip) {
  const H = { headers: ACTIONS_CORS_HEADERS };
  const out = (code, body) => send(res, code, body, H);
  if (req.method === 'OPTIONS') return send(res, 200, '', { type: 'text/plain', headers: ACTIONS_CORS_HEADERS });
  if (!LIMITS.actions.take(ip)) return out(429, { message: 'Too many requests. Please wait a minute.' });
  if (p === '/actions.json') return out(200, actionsJson());
  const q = k => url.searchParams.get(k);
  // serverless: the result named by id or ref may have been made on another instance
  if (sharedOn()) {
    const id = q('id');
    if (id && /^[0-9a-f]{20}$/.test(id)) await warmResult(id);
    else if (q('ref')) { const ref = parseRef(q('ref')); if (ref) await warmResult(resultId({ wallet: ref.wallet, mint: ref.mint, buyTx: null, minute: ref.minute, window: ref.window, cap: config.cohortCap })); }
  }
  const byRef = () => {
    const ref = parseRef(q('ref'));
    if (!ref) return null;
    const inp = { wallet: ref.wallet, mint: ref.mint, buyTx: null, minute: ref.minute, window: ref.window, cap: config.cohortCap };
    return exampleFor(inp) || getResult(resultId(inp)) || { mintOnly: ref.mint };
  };
  const find = () => {
    const id = q('id');
    if (id) return /^[0-9a-f]{20}$/.test(id) ? getResult(id) : null;
    if (q('ref')) return byRef();
    const mint = q('mint');
    return isPubkey(mint) ? { mintOnly: mint } : null;
  };
  if (p === '/api/actions/crowd') {
    if (req.method !== 'GET' && req.method !== 'POST') return out(405, { message: 'Use GET or POST' });
    const r = find();
    if (!r) return out(404, { message: 'This crowd is not known on this server.' });
    if (req.method === 'GET') return out(200, r.mintOnly ? actionGetForMint(r.mintOnly) : actionGet(r));
    return r.mintOnly ? out(400, { message: 'Pick one of the links.' }) : out(200, actionOpen(r));
  }
  if (p === '/api/actions/crowd/open') {
    if (req.method !== 'POST') return out(405, { message: 'Use POST' });
    const id = q('id');
    const r = id && /^[0-9a-f]{20}$/.test(id) ? getResult(id) : null;
    if (!r) return out(404, { message: 'This crowd is not known on this server.' });
    return out(200, actionOpen(r));
  }
  if (p === '/api/actions/crowd/mine') {
    if (req.method !== 'POST') return out(405, { message: 'Use POST' });
    const mint = q('mint');
    if (!isPubkey(mint)) return out(400, { message: 'That is not a Solana token address.' });
    // errors keep the Actions shape { message }, which Blink clients read
    return readJson(req).then(body => {
      const r = actionMine(mint, String(body.account || ''));
      return r ? out(200, r) : out(400, { message: 'That is not a Solana wallet address.' });
    }, e => out(e instanceof AppError ? e.status : 400, { message: e && e.message ? e.message : 'The request body is not valid JSON' }));
  }
  return out(404, { message: 'Not found' });
}

// Serverless: a progress stream for an analysis that runs on another instance. It cannot relay that run's steps,
// so it waits (with pings) for the result to reach the shared store and sends it as the stream's "done", or
// sends the run's error. It ends before the function limit; the page then asks for the result directly.
const FOLLOW_POLL_MS = 3000;
// stale: the copy this instance held when the stream opened (an example's snapshot, or an older run): only a
// result other than that one ends the wait.
async function followRemote(req, res, id, ip, first, { stale = null } = {}) {
  if (first.status === 'error') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', ...SECURITY });
    res.write(`event: error\ndata: ${JSON.stringify(first.error || { error: FAILED_MESSAGE, code: 'failed', status: 502 })}\n\n`);
    return res.end();
  }
  streams++;
  streamsByIp.set(ip, (streamsByIp.get(ip) || 0) + 1);
  let open = true;
  res.on('close', () => { open = false; streams--; const n = (streamsByIp.get(ip) || 1) - 1; if (n > 0) streamsByIp.set(ip, n); else streamsByIp.delete(ip); });
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no', ...SECURITY });
  res.write(': waiting for the result\n\n');
  const until = Date.now() + Math.max(30e3, config.functionMaxSeconds * 1000 - 20e3);
  let lastPing = Date.now();
  while (open && Date.now() < until) {
    await new Promise(r => setTimeout(r, FOLLOW_POLL_MS));
    if (!open) return;
    const newer = async () => { await warmResult(id, { force: !!stale }); const r = getResult(id); return r && !(stale && (r.asOf || 0) === (stale.asOf || 0)) ? r : null; };
    const r = await newer();
    if (r) { res.write(`event: done\ndata: ${JSON.stringify(r)}\n\n`); return res.end(); }
    const j = await remoteJob(id);
    if (!j || j.status === 'error') {
      // the marker says done but the result was not found yet: one more look on the next round
      if (!j) { const again = await newer(); if (again) { res.write(`event: done\ndata: ${JSON.stringify(again)}\n\n`); return res.end(); } }
      res.write(`event: error\ndata: ${JSON.stringify((j && j.error) || { error: FAILED_MESSAGE, code: 'failed', status: 502 })}\n\n`);
      return res.end();
    }
    if (Date.now() - lastPing > 15e3) { res.write(': ping\n\n'); lastPing = Date.now(); }
  }
  if (open) res.end();
}

export function healthTokenOk(sent, token = config.healthToken) {
  if (!token || typeof sent !== 'string' || sent.length !== token.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(token));
}

// A result as the page gets it. An example, or a result finished more than 10 minutes ago (the page then calls it
// saved and offers a refresh), has its headline said as of its own time: its sell values and balances are from
// then, not now.
export const SAVED_AFTER = 600;
export function asServed(r, { example = false, now = config.fixedNow || nowSec() } = {}) {
  if (!r || !r.crowd || !r.token || !(example || now - (r.asOf || 0) > SAVED_AFTER)) return r;
  return { ...r, headline: headline(r, { savedAt: r.asOf }).sentence, ...(Array.isArray(r.notes) ? { notes: r.notes.map(savedNote) } : {}) };
}
// Notes written by older versions in the present tense ("holds nothing now", "today's price"), said as of the
// time the result was read, like the rest of a saved result. Notes already written without a tense stay as they are.
export function savedNote(n) {
  if (typeof n !== 'string') return n;
  return n
    .replace(/^(\d[\d,]*) (seller holds|sellers hold) nothing now, but/, (_, k, w) => `${k} ${w.startsWith('sellers') ? 'sellers' : 'seller'} held nothing when this was read, but`)
    .replace(/^(\d[\d,]*) (smaller )?(bag|bags) still held by crowd wallets (is|are) /, (_, k, sm, b, v) => `${k} ${sm || ''}${b} held by crowd wallets when this was read ${v} `)
    .replace(/ at the same ratio to today's price as the live Jupiter quotes/, ' at the same ratio to the token price then as the live Jupiter quotes');
}

// The request handler on its own: the local server below and the serverless entry (api/index.mjs) both use it.
let lastSweep = Date.now();
export function handleRequest(req, res) {
  if (config.serverless) {
    res.setHeader('x-bwy-instance', INSTANCE);
    // no timers run between calls, so old /tmp cache files are swept from here, at most every 6 hours
    if (Date.now() - lastSweep > 6 * 3600e3) { lastSweep = Date.now(); try { sweepCache(); } catch { /* the cache is optional */ } }
  }
  return handle(req, res).catch(e => {
    if (e instanceof AppError) return send(res, e.status, { error: e.message, code: e.code }, p0(req));
    if (e instanceof CgError && e.code === 'budget') return send(res, 503, { error: BUDGET_MESSAGE, code: 'budget' }, p0(req));
    const b = errorBody(e);
    if (b.code === 'failed') console.error('request failed:', req.method, (req.url || '').split('?')[0].replace(/[1-9A-HJ-NP-Za-km-z]{32,}/g, '<addr>'), safeMessage(e));
    send(res, b.status || 500, { error: b.code === 'failed' ? FAILED_MESSAGE : b.error, code: b.code }, p0(req));
  });
}

export function createServer() {
  return http.createServer(handleRequest);
}
// actions routes keep their CORS headers on errors too
const p0 = req => (String(req.url || '').startsWith('/api/actions/') ? { headers: ACTIONS_CORS_HEADERS } : {});

process.on('unhandledRejection', e => console.error('unhandled rejection:', safeMessage(e)));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createServer();
  server.on('error', e => {
    console.error(e && e.code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Stop the other program or set PORT to a free port.` : `The server could not start: ${safeMessage(e)}`);
    process.exit(1);
  });
  server.listen(config.port, config.host, () => {
    console.log(`Bought With You on http://localhost:${config.port}  (RPC: ${rpcMode()}, crowd cap ${config.cohortCap}${config.fixtures ? ', replaying fixtures' : ''})`);
    if (!config.cgKey && !config.fixtures) console.log('Warning: COINGECKO_API_KEY is not set; only the examples can be shown.');
    if (!config.trustProxy && !isLocalOrigin(config.publicOrigin)) console.log(`Warning: PUBLIC_ORIGIN is ${config.publicOrigin} but TRUST_PROXY is 0. Behind a reverse proxy every visitor then shares one rate limit bucket (the proxy's address); set TRUST_PROXY=1 when the server is reachable through the proxy alone.`);
  });
  // old CoinGecko answers leave the disk cache (CACHE_MAX_DAYS), at start and twice a day
  const sweep = () => { const n = sweepCache(); if (n) console.log(`cache: removed ${n} old files (cache over ${config.cacheMaxDays} days, results over ${config.resultsMaxDays} days)`); };
  setTimeout(sweep, 5000).unref();
  setInterval(sweep, 12 * 3600e3).unref();
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
