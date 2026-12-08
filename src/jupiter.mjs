// Jupiter (lite API, no key): quotes for "sell now" and the exit queue, and the unsigned swap transaction for
// the optional sell that the user previews and signs in their own wallet. We never sign and never send.
import { config, WSOL } from './config.mjs';
import { Limiter, sleep, addUsage } from './util.mjs';
import { replaying, replayGet, record, keyOf } from './fixtures.mjs';
import { usageScope } from './coingecko.mjs';

const limiter = new Limiter({ rps: config.jupRps, concurrency: 2, minRps: 0.2, name: 'jupiter' });
// with this many requests already waiting for Jupiter, a new quote fails at once instead of waiting in line
export const JUP_QUEUE_MAX = 10;
const quoteCache = new Map();
const QUOTE_TTL = 30e3;
// the quote cache stays small: expired entries go when it passes QUOTE_CACHE_MAX, then the oldest
export const QUOTE_CACHE_MAX = Math.max(10, +process.env.QUOTE_CACHE_MAX || 2000);
function cacheQuote(key, value) {
  quoteCache.set(key, { at: Date.now(), value });
  if (quoteCache.size <= QUOTE_CACHE_MAX || config.record) return;
  const now = Date.now();
  for (const [k, v] of quoteCache) if (now - v.at >= QUOTE_TTL) quoteCache.delete(k);
  while (quoteCache.size > QUOTE_CACHE_MAX) quoteCache.delete(quoteCache.keys().next().value);
}
export const quoteCacheSize = () => quoteCache.size;
// when Jupiter made each quote (a cached quote keeps its first time), for the freshness check in the sell flow
const quoteTimes = new WeakMap();
export const quoteTime = q => (q && typeof q === 'object' && quoteTimes.get(q)) || Date.now();

export class NoRoute extends Error { constructor(msg) { super(msg || 'No route'); this.noRoute = true; } }
// Jupiter refused the request itself (an amount it cannot parse): not a failed or busy answer
export class BadQuoteRequest extends Error { constructor(msg) { super(msg || 'Bad quote request'); this.badRequest = true; } }
const U64_MAX = 18446744073709551615n;

async function jfetch(url, init, timeoutMs) {
  return limiter.run(async () => {
    addUsage('jup');
    const s = usageScope.getStore(); if (s) s.jup++;
    try {
      const r = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const body = await r.json().catch(() => null);
      return { status: r.status, body };
    } catch (e) { return { status: 0, body: null, err: e && e.name === 'TimeoutError' ? 'timed out' : 'network error' }; }
  });
}

// Quote selling `amount` (raw integer string) of `mint` for SOL. Returns the raw Jupiter quote.
// Throws NoRoute when Jupiter has no route; other failures throw a plain Error.
export async function rawQuote(mint, amount, { slippageBps = 300, outputMint = WSOL } = {}) {
  const amt = BigInt(amount);
  if (amt <= 0n) throw new NoRoute('Nothing to sell');
  if (amt > U64_MAX) throw new BadQuoteRequest('The amount is larger than any token account can hold');
  const key = keyOf('quote', mint, String(amt), slippageBps, outputMint);
  if (replaying()) {
    const r = replayGet('jup', key);
    if (r && r.noRoute) throw new NoRoute(r.error);
    return r;
  }
  const hit = quoteCache.get(key);
  // while recording fixtures, a quote is asked once per process (see coingecko.mjs)
  if (hit && (config.record || Date.now() - hit.at < QUOTE_TTL)) { if (hit.value.noRoute) throw new NoRoute(hit.value.error); return hit.value; }
  if (limiter.queue.length >= JUP_QUEUE_MAX) throw new Error('Jupiter is busy');
  const url = `${config.jupBase}/quote?inputMint=${mint}&outputMint=${outputMint}&amount=${amt}&slippageBps=${slippageBps}&restrictIntermediateTokens=true`;
  let last = null;
  for (let i = 0; i < 2; i++) {
    if (i) await sleep(600);
    const r = await jfetch(url, { headers: { accept: 'application/json' } }, 3000);
    if (r.status === 200 && r.body && r.body.outAmount) {
      limiter.ok();
      cacheQuote(key, r.body);
      quoteTimes.set(r.body, Date.now());
      record('jup', key, r.body);
      return r.body;
    }
    const msg = String(r.body?.error || r.body?.message || r.err || `HTTP ${r.status}`);
    if (r.status === 429) { limiter.throttled(); last = new Error('Jupiter is busy'); continue; }
    if (r.status === 400 && /cannot be parsed|ParseIntError|invalid amount/i.test(msg)) throw new BadQuoteRequest('Jupiter could not read the amount');
    if (/no route|could not find any route|not tradable|cannot be traded|TOKEN_NOT_TRADABLE/i.test(msg) || r.body?.errorCode === 'COULD_NOT_FIND_ANY_ROUTE') {
      const v = { noRoute: true, error: msg };
      cacheQuote(key, v);
      record('jup', key, v);
      throw new NoRoute(msg);
    }
    last = new Error('Jupiter quote failed: ' + msg.slice(0, 120));
  }
  throw last;
}

// The parts of a quote the app shows.
export function quoteSummary(q) {
  const out = +q.outAmount / 1e9;
  return {
    outSol: out,
    minOutSol: +q.otherAmountThreshold / 1e9,
    priceImpactPct: q.priceImpactPct != null ? +q.priceImpactPct * 100 : null,
    route: [...new Set((q.routePlan || []).map(r => r.swapInfo?.label).filter(Boolean))],
    inAmount: q.inAmount,
    slippageBps: q.slippageBps,
  };
}

// Unsigned swap transaction for the user's wallet to sign (base64 v0 transaction).
export async function swapTx(quoteResponse, userPublicKey) {
  const key = keyOf('swap', quoteResponse.inputMint, quoteResponse.inAmount, quoteResponse.outAmount, userPublicKey);
  if (replaying()) return replayGet('jup', key);
  // the same queue limit as quotes, so swap builds never pile up behind the shared Jupiter limiter
  if (limiter.queue.length >= JUP_QUEUE_MAX) throw new Error('Jupiter is busy');
  const body = {
    quoteResponse, userPublicKey, dynamicComputeUnitLimit: true,
    prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 200000, priorityLevel: 'medium' } },
  };
  const r = await jfetch(`${config.jupBase}/swap`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) }, 10000);
  if (r.status !== 200 || !r.body?.swapTransaction) throw new Error('Jupiter could not build the swap: ' + String(r.body?.error || r.err || `HTTP ${r.status}`).slice(0, 120));
  const out = { swapTransaction: r.body.swapTransaction, lastValidBlockHeight: r.body.lastValidBlockHeight, simulationError: r.body.simulationError ?? null };
  record('jup', key, out);
  return out;
}
