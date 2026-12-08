// What a bag pays if sold now. Jupiter quotes first (route aware, and they only ever pay out real SOL or USDC);
// when Jupiter has no route or fails, a rough constant product estimate on the pool with the most real money.
// Only the SOL/USDC/USDT side of a pool counts. reserve_in_usd, total_reserve_in_usd, base_token_liquidity_usd
// and FDV are never used for a sell value.
import { QUOTES, WSOL } from './config.mjs';
import { num, toRaw } from './util.mjs';
import { rawQuote, quoteSummary } from './jupiter.mjs';

export const FALLBACK_FEE = 0.0125;

// Pools from the multi pool endpoint (with include_composition) where our token is the base and the quote is
// SOL, USDC or USDT. Reads only the fields named here.
export function qualifyingPools(multiBody, mint) {
  const out = [];
  for (const p of multiBody?.data || []) {
    const a = p.attributes || {};
    const rel = p.relationships || {};
    const base = String(rel.base_token?.data?.id || '').replace(/^solana_/, '');
    const quote = String(rel.quote_token?.data?.id || '').replace(/^solana_/, '');
    if (base !== mint || !QUOTES[quote]) continue;
    const quoteBalance = num(a.quote_token_balance), baseBalance = num(a.base_token_balance);
    const quotePriceUsd = num(a.quote_token_price_usd);
    out.push({
      address: a.address,
      name: a.name || null,
      dex: String(rel.dex?.data?.id || ''),
      quote, quoteSymbol: QUOTES[quote],
      quoteBalance, baseBalance,
      priceQuote: num(a.base_token_price_quote_token),
      quotePriceUsd,
      quoteUsd: quoteBalance != null && quotePriceUsd != null ? quoteBalance * quotePriceUsd : null,
      createdAt: a.pool_created_at || null,
    });
  }
  return out.sort((x, y) => (y.quoteUsd || 0) - (x.quoteUsd || 0));
}

// The pool the rough estimate uses: largest real quote side in USD, with money in it.
export const fallbackPool = pools => pools.find(p => p.quoteBalance > 0 && p.baseBalance > 0 && p.priceQuote > 0) || null;

// Constant product on one pool: out = min(Y d' / (x + d'), 0.98 yReal), d' = d (1 - fee). On most pools the
// effective quote reserve is capped at what the pool really holds, Y = min(price_quote * x, yReal). PumpSwap
// pools trade on a curve with Y = price_quote * x, more than their real SOL (Jupiter's quotes follow that curve
// exactly, measured on Blep at 1, 1.3, 1.6, 2, 2.8 and 3.5 times the bag ahead, and it has no route past the
// real SOL), so there only the payout is capped. A concentrated liquidity pool (Meteora DLMM or DAMM, Orca,
// Raydium CLMM) can hold far more real money than price_quote * x: its money sits in price ranges below today's
// price, not against its token balance (review case Pois: 2,610 SOL real against p x of 225 SOL). There the
// depth comes from the real money at today's price, Y = yReal and x = yReal / price_quote, rather than from a
// token balance that would make the pool look 10 times thinner. Sells several amounts one after another (the
// first sells first) and returns each payout in quote units.
export const VIRTUAL_CURVE_DEXES = new Set(['pumpswap']);
export function fallbackSequence(pool, amounts, fee = FALLBACK_FEE) {
  let x = pool.baseBalance, yReal = pool.quoteBalance;
  let Y;
  if (VIRTUAL_CURVE_DEXES.has(pool.dex)) Y = pool.priceQuote * x;
  else if (pool.priceQuote * x < yReal) { Y = yReal; x = yReal / pool.priceQuote; }
  else Y = yReal;
  const outs = [];
  for (const d of amounts) {
    if (!(d > 0) || !(yReal > 0) || !(x > 0)) { outs.push(0); continue; }
    const dd = d * (1 - fee);
    let out = Y * dd / (x + dd);
    out = Math.max(0, Math.min(out, 0.98 * yReal));
    outs.push(out);
    x += dd; Y = Math.max(0, Y - out); yReal -= out;
  }
  return outs;
}
export const fallbackOut = (pool, d, fee) => fallbackSequence(pool, [d], fee)[0];

// quote units to SOL and USD
function toSolUsd(pool, out, solUsd) {
  if (pool.quote === WSOL) return { sol: out, usd: solUsd ? out * solUsd : null };
  const usd = out * (pool.quotePriceUsd || 1);
  return { sol: solUsd ? usd / solUsd : null, usd };
}

// With no pool to estimate from, "it cannot be sold for anything" is said only when it is known: the pool reads
// worked, the token has SOL/USDC/USDT pools and none holds money, and Jupiter itself found no route (or this is
// an estimate only run, which never asks Jupiter). A timeout, a busy answer or a failed pool read is "unknown".
function noPoolAnswer(ctx, jupErr) {
  const reason = jupErr && jupErr.noRoute ? 'no route' : 'quote failed';
  const known = ctx.poolsOk !== false && (ctx.pools || []).length > 0 && ((jupErr && jupErr.noRoute) || ctx.estimateOnly);
  return known ? { sol: 0, usd: 0, estimate: true, noMoney: true, reason } : { sol: null, usd: null, estimate: true, unknown: true, reason };
}

// sellNow: amountRaw is a raw integer amount (string or BigInt); decimals of the token.
// ctx: { pools (qualifyingPools), solUsd, poolsOk (false when a pool read failed), estimateOnly (never ask
// Jupiter), quote (optional override of rawQuote, for tests) }
export async function sellNow(mint, amountRaw, decimals, ctx) {
  const raw = BigInt(amountRaw || 0);
  if (raw <= 0n) return { sol: 0, usd: 0, estimate: false, nothing: true };
  const quote = ctx.quote || rawQuote;
  let jupErr = null;
  if (!ctx.estimateOnly) {
    try {
      const q = await quote(mint, String(raw), { slippageBps: 300 });
      const s = quoteSummary(q);
      return { sol: s.outSol, usd: ctx.solUsd ? s.outSol * ctx.solUsd : null, minOutSol: s.minOutSol, priceImpactPct: s.priceImpactPct, route: s.route, estimate: false };
    } catch (e) { jupErr = e; }
  }
  const pool = fallbackPool(ctx.pools || []);
  if (!pool) return noPoolAnswer(ctx, jupErr);
  const d = Number(raw) / 10 ** decimals;
  const out = fallbackOut(pool, d);
  // the estimate hit the cap: it is all the real money the pool could ever pay, an upper bound and never "low"
  const capped = out > 0 && out >= 0.98 * pool.quoteBalance * (1 - 1e-9);
  return { ...toSolUsd(pool, out, ctx.solUsd), estimate: true, pool: pool.address, poolQuote: pool.quoteSymbol, ...(capped ? { capped: true } : {}), reason: jupErr && jupErr.noRoute ? 'no route' : 'quote failed' };
}

// Plain words for a pool estimate. A capped one is the most the pool could pay; with no route from Jupiter the
// sale may not go through at all; only an uncapped estimate after a timeout or busy answer is "likely low".
export function estimateWords(v) {
  const noRoute = v && v.reason === 'no route';
  if (v && v.capped) return `This is at most all the real ${v.poolQuote || 'SOL'} in the pool. ${noRoute ? 'Jupiter could not route this sale' : 'Jupiter did not answer'}, so the sale may pay much less or not go through.`;
  if (noRoute) return 'Jupiter found no route for this sale, so this is a rough estimate from the pool, and the sale may not go through.';
  return 'Jupiter did not answer, so this is a rough estimate from the pool, likely low.';
}

// A constant product curve out(d) = y d / (x + d) through two sales of the same token (d1 paid o1, d2 paid o2,
// in SOL). The bigger sale must pay more in all and less per token, else there is no such curve (null).
export function fitCurve(d1, o1, d2, o2) {
  if (!(d1 > 0 && d2 > 0 && o1 > 0 && o2 > 0) || d1 === d2) return null;
  if (d1 > d2) [d1, o1, d2, o2] = [d2, o2, d1, o1];
  const a1 = o1 / d1, a2 = o2 / d2;
  if (!(o2 > o1) || !(a1 > a2)) return null;
  const x = (o2 - o1) / (a1 - a2);
  const y = a1 * (x + d1);
  return x > 0 && y > 0 && isFinite(x) && isFinite(y) ? { x, y } : null;
}
// The same curve through one sale and the spot price (SOL per token, the limit of out/d for a tiny sale).
export function fitCurveSpot(d, o, spot) {
  if (!(d > 0 && o > 0 && spot > 0) || !(spot * d > o)) return null;
  const x = o * d / (spot * d - o);
  return x > 0 && isFinite(x) ? { x, y: spot * x } : null;
}
// The real money in the pools (their SOL, USDC and USDT side), in SOL. No sale can pay more than this.
export function realMoneySol(pools, solUsd) {
  let sol = 0;
  for (const p of pools || []) {
    if (!(p.quoteBalance > 0)) continue;
    if (p.quote === WSOL) sol += p.quoteBalance;
    else if (solUsd) sol += p.quoteBalance * (p.quotePriceUsd || 1) / solUsd;
  }
  return sol;
}

// What U pays on the curve after A was sold first, and what is left in the curve's money after A.
export function afterOnCurve(c, A, U) {
  const out = d => c.y * d / (c.x + d);
  const oa = out(A);
  return { sol: Math.max(0, out(A + U) - oa), aheadSol: oa, left: c.y - oa };
}

// The rough model over every pool at once: each pool is the constant product of fallbackSequence (in SOL), and a
// sale goes in small steps, each step to the pool that pays the most for it (how a router splits a sale). The
// holders ahead sell A tokens first, and keep selling until the model has paid out at least what Jupiter said they
// take (oaSol): the money left for the bag is then never more than Jupiter's own answer leaves. Then the bag is
// sold. Returns what the bag gets in SOL, or null when no pool can be modelled.
export function poolsModelShare(pools, solUsd, a, oaSol, u, fee = FALLBACK_FEE) {
  const st = [];
  for (const p of pools || []) {
    if (!(p.quoteBalance > 0 && p.baseBalance > 0 && p.priceQuote > 0)) continue;
    const conv = p.quote === WSOL ? 1 : solUsd ? (p.quotePriceUsd || 1) / solUsd : null;
    if (!conv) continue;
    let x = p.baseBalance, Y;
    const yReal = p.quoteBalance;
    if (VIRTUAL_CURVE_DEXES.has(p.dex)) Y = p.priceQuote * x;
    else if (p.priceQuote * x < yReal) { Y = yReal; x = yReal / p.priceQuote; }
    else Y = yReal;
    st.push({ x, Y: Y * conv, yReal: yReal * conv });
  }
  if (!st.length || !(a > 0) || !(u > 0)) return null;
  const step = d => {
    const dd = d * (1 - fee);
    let best = null, bestOut = 0;
    for (const s of st) {
      const o = Math.min(s.Y * dd / (s.x + dd), 0.98 * s.yReal);
      if (o > bestOut) { bestOut = o; best = s; }
    }
    if (!best) return 0;
    best.x += dd; best.Y = Math.max(0, best.Y - bestOut); best.yReal -= bestOut;
    return bestOut;
  };
  const STEPS = 400;
  let taken = 0;
  for (let i = 0; i < STEPS; i++) taken += step(a / STEPS);
  // the model pays less for A than Jupiter does: keep selling (up to 10 times A more) until it has paid as much
  for (let i = 0; taken < oaSol && i < 10 * STEPS; i++) {
    const o = step(a / STEPS);
    if (!(o > 0)) break;
    taken += o;
  }
  let got = 0;
  for (let i = 0; i < 100; i++) got += step(u / 100);
  return got;
}

// What the user gets after `aheadRaw` tokens are sold first. Two independent Jupiter quotes, quote(A + U) minus
// quote(A), are not used when U is small next to A: Jupiter splits big sales over pools in whole percent steps,
// so the two are not monotonic and their difference is mostly noise. Instead four live quotes around the
// holders ahead are read: 0.9 A, A, 1.1 A and B = A + max(U, A / 2). Only when they pay more for every bigger
// size and less per token past each step (the shape every pool curve has) is one constant product curve fitted
// through A and B, and U sold on it after A. On one pool that curve is exact (checked against Jupiter at several
// sizes). Even then the bag never gets more per token than the last tenth of A paid, (quote(A) minus
// quote(0.9 A)) / 0.1 A; when that bound decides, the answer is "at most" that much.
// When the quotes do not have that shape (review cases Pois: 3,781.11 SOL for 0.9 A against 3,780.03 SOL for A;
// 1.1 A paying less than A + U), they are noise at this depth, bigger than the share itself, and no curve or
// bound is taken from them. The share then comes from the rough model over every pool's real composition
// (poolsModelShare) and is always a rough estimate; with no pool to model it is unknown (never a made up 0).
// Any share at drained depth (the holders ahead take half the pools' real money or more) is a rough estimate
// too: there single quotes move by several SOL between reads.
// Once Jupiter has quoted A, its quote is always what the holders ahead take. The user never gets more than the
// real money left in the pools after A, and "the pool is empty for you" is said only from the real money: when
// the holders ahead leave under 2 percent of it. A share of 0 never says "empty" on its own.
// When Jupiter cannot quote A, both legs come from the fallback model, applied in order (A first, then the user).
// ctx as in sellNow.
export const EMPTY_SHARE = 0.02;
export const DRAINED_SHARE = 0.5;
export async function sellAfter(mint, aheadRaw, userRaw, decimals, ctx, alone = null) {
  const A = BigInt(aheadRaw || 0), U = BigInt(userRaw || 0);
  if (U <= 0n) return { sol: 0, usd: 0, estimate: false, nothing: true };
  if (A <= 0n) return alone || sellNow(mint, U, decimals, ctx);
  const quote = ctx.quote || rawQuote;
  const a = Number(A) / 10 ** decimals, u = Number(U) / 10 ** decimals;
  const usdOf = sol => (ctx.solUsd ? sol * ctx.solUsd : null);
  const real = realMoneySol(ctx.pools, ctx.solUsd);
  // "empty for you" only from the real money the holders ahead leave in the pools
  const emptyFrom = takenSol => real > 0 && takenSol != null && Math.max(0, real - takenSol) < EMPTY_SHARE * real;
  let oa;
  try {
    if (ctx.estimateOnly) throw new Error('estimate only');
    const qa = await quote(mint, String(A), { slippageBps: 300 });
    oa = +qa.outAmount / 1e9;
    if (!(oa >= 0) || !isFinite(oa)) throw new Error('no quote for the holders ahead');
  } catch (e) {
    const pool = fallbackPool(ctx.pools || []);
    if (!pool) return noPoolAnswer(ctx, e);
    const [fa, fu] = fallbackSequence(pool, [a, u]);
    const ra = toSolUsd(pool, fa, ctx.solUsd), ru = toSolUsd(pool, fu, ctx.solUsd);
    // the bag's leg hit the cap: it is all the real money left after A, an upper bound
    const capped = fu > 0 && fu >= 0.98 * (pool.quoteBalance - fa) * (1 - 1e-9);
    return { ...ru, aheadSol: ra.sol, aheadUsd: ra.usd, estimate: true, pool: pool.address, emptyAfter: emptyFrom(ra.sol), ...(capped ? { capped: true } : {}) };
  }
  const tryQuote = async raw => {
    try { const o = +(await quote(mint, String(raw), { slippageBps: 300 })).outAmount / 1e9; return o >= 0 && isFinite(o) ? o : null; } catch { return null; }
  };
  const B = A + (U > A / 2n ? U : A / 2n), A9 = A - A / 10n, A11 = A + A / 10n;
  const b = Number(B) / 10 ** decimals, a9 = Number(A9) / 10 ** decimals, a11 = Number(A11) / 10 ** decimals;
  const ob = await tryQuote(B);
  const o9 = await tryQuote(A9);
  const o11 = await tryQuote(A11);
  // the shape check: every bigger size pays more, and each step pays less per token than the one before (a
  // tenth of a percent of slack in the rates, so rounding in the quotes never fails an exact curve)
  const pts = [[a9, o9], [a, oa], [a11, o11], [b, ob]];
  let shaped = pts.every(p => p[1] != null) && a > a9 && a11 > a && b > a11;
  if (shaped) {
    const rates = [];
    for (let i = 1; i < pts.length; i++) {
      const dO = pts[i][1] - pts[i - 1][1];
      if (!(dO > 0)) { shaped = false; break; }
      rates.push(dO / (pts[i][0] - pts[i - 1][0]));
    }
    if (shaped) for (let i = 1; i < rates.length; i++) if (rates[i] > rates[i - 1] * 1.001) shaped = false;
  }
  const drained = real > 0 && oa >= DRAINED_SHARE * real;
  const aheadUsd = usdOf(oa);
  let sol = null, rough = drained, atMost = false, fromPools = false;
  if (shaped) {
    const curve = fitCurve(a, oa, b, ob);
    sol = curve ? afterOnCurve(curve, a, u).sol : Math.min(ob - oa, (ob - oa) / (b - a) * u);
    const rate = (oa - o9) / (a - a9);
    if (rate * u < sol * 0.999) { sol = rate * u; atMost = true; rough = true; }
  } else {
    sol = poolsModelShare(ctx.pools, ctx.solUsd, a, oa, u);
    rough = true; fromPools = sol != null;
  }
  if (sol == null || !isFinite(sol)) return { sol: null, usd: null, aheadSol: oa, aheadUsd, estimate: true, unknown: true, reason: 'the quotes are too noisy and no pool can be modelled' };
  if (real > 0) sol = Math.min(sol, 0.98 * Math.max(0, real - oa));
  sol = Math.max(0, sol);
  return { sol, usd: usdOf(sol), aheadSol: oa, aheadUsd, estimate: rough, modelled: true, emptyAfter: emptyFrom(oa), ...(atMost ? { atMost: true } : {}), ...(fromPools ? { fromPools: true } : {}) };
}

export { toRaw };
