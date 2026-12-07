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
  return { ...toSolUsd(pool, out, ctx.solUsd), estimate: true, pool: pool.address, reason: jupErr && jupErr.noRoute ? 'no route' : 'quote failed' };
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

// What the user gets after `aheadRaw` tokens are sold first. Two independent Jupiter quotes, quote(A + U) minus
// quote(A), are not used when U is small next to A: Jupiter splits big sales over pools in whole percent steps,
// so the two are not monotonic and their difference is mostly noise. Instead one constant product curve is
// fitted to two live quotes past the holders ahead: A, and B = A + max(U, A / 2), and U is sold on it after A.
// On one pool that curve is exact (checked against Jupiter at several sizes); over several pools it follows
// what selling more after A really adds, where a curve through the user's small bag and A would not (it held
// far more money than the pools on Pois). When the two quotes fit no curve, the straight line between them is
// used. When B pays no more than A (Jupiter's routes are drained past A, review case Pois: 3,427.9993 SOL for A
// and 3,424.6404 SOL for 1.5 A) or the quote of B fails, the curve goes through the bag's own quote (or the spot
// price) and A, and the answer is a rough estimate.
// Once Jupiter has quoted A, its quote is always what the holders ahead take: the pool model below is never
// mixed in for that leg. Whatever the curve says, the user never gets more than the real money left in the pools
// after A, and "the pool is empty for you" is said when the holders ahead leave under 2 percent of that real
// money. When no curve fits at all, the user's share is unknown (never a made up number).
// When Jupiter cannot quote A, both legs come from the fallback model, applied in order (A first, then the user).
// ctx as in sellNow, plus spotSol (SOL per whole token, optional).
export const EMPTY_SHARE = 0.02;
export async function sellAfter(mint, aheadRaw, userRaw, decimals, ctx, alone = null) {
  const A = BigInt(aheadRaw || 0), U = BigInt(userRaw || 0);
  if (U <= 0n) return { sol: 0, usd: 0, estimate: false, nothing: true };
  if (A <= 0n) return alone || sellNow(mint, U, decimals, ctx);
  const quote = ctx.quote || rawQuote;
  const a = Number(A) / 10 ** decimals, u = Number(U) / 10 ** decimals;
  const usdOf = sol => (ctx.solUsd ? sol * ctx.solUsd : null);
  let own, oa;
  try {
    if (ctx.estimateOnly) throw new Error('estimate only');
    own = alone || await sellNow(mint, U, decimals, ctx);
    const qa = await quote(mint, String(A), { slippageBps: 300 });
    oa = +qa.outAmount / 1e9;
    if (!(oa >= 0) || !isFinite(oa)) throw new Error('no quote for the holders ahead');
  } catch (e) {
    const pool = fallbackPool(ctx.pools || []);
    if (!pool) return noPoolAnswer(ctx, e);
    const [fa, fu] = fallbackSequence(pool, [a, u]);
    const ra = toSolUsd(pool, fa, ctx.solUsd), ru = toSolUsd(pool, fu, ctx.solUsd);
    return { ...ru, aheadSol: ra.sol, aheadUsd: ra.usd, estimate: true, pool: pool.address, emptyAfter: fu <= 0 || ru.sol < 1e-9 };
  }
  const B = A + (U > A / 2n ? U : A / 2n);
  const b = Number(B) / 10 ** decimals;
  let ob = null;
  try { ob = +(await quote(mint, String(B), { slippageBps: 300 })).outAmount / 1e9; } catch { ob = null; }
  if (!(ob >= 0) || !isFinite(ob)) ob = null;
  // a curve through the bag's own live quote (or the spot price) and A
  const ownCurve = () => (own && !own.estimate && own.sol > 0 ? fitCurve(u, own.sol, a, oa) : null) || fitCurveSpot(a, oa, ctx.spotSol);
  let sol = null, curve = null, rough = false;
  if (ob != null) curve = fitCurve(a, oa, b, ob);
  if (curve) sol = afterOnCurve(curve, a, u).sol;
  // the two quotes fit no curve (Jupiter's split): the straight line between them
  else if (ob != null && ob > oa) sol = Math.min(ob - oa, (ob - oa) / (b - a) * u);
  else {
    // B pays no more than A, or B has no quote: what selling more after A adds is not in Jupiter's answers
    curve = ownCurve();
    if (curve) { sol = afterOnCurve(curve, a, u).sol; rough = ob != null; }
  }
  const aheadUsd = usdOf(oa);
  if (sol == null) return { sol: null, usd: null, aheadSol: oa, aheadUsd, estimate: true, unknown: true, reason: 'no curve fits the quotes' };
  const real = realMoneySol(ctx.pools, ctx.solUsd);
  let emptyAfter = sol < 1e-9 || (curve ? afterOnCurve(curve, a, u).left <= 0.001 * curve.y : false);
  if (real > 0) {
    const leftReal = Math.max(0, real - oa);
    sol = Math.min(sol, 0.98 * leftReal);
    // the holders ahead leave under 2 percent of the real money: the pool is empty for you
    if (leftReal < EMPTY_SHARE * real) emptyAfter = true;
  }
  sol = Math.max(0, sol);
  return { sol, usd: usdOf(sol), aheadSol: oa, aheadUsd, estimate: rough, modelled: true, emptyAfter };
}

export { toRaw };
