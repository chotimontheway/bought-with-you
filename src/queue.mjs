// The Exit Queue: the biggest holders (CoinGecko top 40, beta) lined up ahead of the user, and what the user's
// bag pays if they sell before or after them. "In profit" is decided here (price above average buy price),
// because CoinGecko's unrealized PnL is sometimes inconsistent with the holder's value.
import { num, toRaw } from './util.mjs';
import { sellNow, sellAfter } from './value.mjs';

export const SCENARIOS = [
  { key: 'profit', label: 'Holders in profit sell first' },
  { key: 'bigger', label: 'Every bigger holder sells first' },
  { key: 'first', label: 'You sell first' },
];

export function holderRows(body, { priceUsd, decimals, exclude = new Set() }) {
  const a = body?.data?.attributes || {};
  const rows = [];
  for (const h of a.holders || []) {
    if (!h || !h.address) continue;
    const avg = num(h.average_buy_price_usd);
    const amount = num(h.amount) || 0;
    const row = {
      rank: h.rank, address: h.address, label: h.label || null,
      amount, amountRaw: toRaw(h.amount, decimals).toString(),
      percentage: num(h.percentage), valueUsd: num(h.value),
      averageBuyPriceUsd: avg, costKnown: avg != null && avg > 0,
      inProfit: avg != null && avg > 0 && priceUsd > avg,
      profitPct: avg != null && avg > 0 ? (priceUsd / avg - 1) * 100 : null,
      buyCount: h.total_buy_count ?? null, sellCount: h.total_sell_count ?? null,
      excluded: null,
    };
    if (row.label === 'LP') row.excluded = 'pool';
    else if (exclude.has(row.address)) row.excluded = exclude.get ? exclude.get(row.address) : 'excluded';
    rows.push(row);
  }
  return { rows, lastUpdatedAt: a.last_updated_at || null };
}

// A scenario whose holders ahead include every holder ahead in another scenario (and more) can never pay the
// user more than that one: more is sold first from the same pools. Two models (or two Jupiter quotes read a
// moment apart) can still disagree, so the bigger line is held to the smaller line's payout and marked. In the
// same way the bigger group ahead takes at least what the smaller group inside it takes (Jupiter can quote a
// bigger sale for less when its routes are drained; the bigger group could always sell just the smaller part).
const isSuperset = (t, s) => s !== t && s.aheadCount < t.aheadCount && s.aheadAddresses.every(a => t.aheadAddresses.includes(a));
export function clampSupersets(scenarios) {
  const known = scenarios.filter(s => s.you && s.you.sol != null && !s.you.unknown).sort((a, b) => a.aheadCount - b.aheadCount);
  for (const t of known) {
    for (const s of known) {
      if (!isSuperset(t, s)) continue;
      if (t.you.sol > s.you.sol) {
        t.you.sol = s.you.sol; t.you.usd = s.you.usd;
        t.you.estimate = t.you.estimate || s.you.estimate;
        if (s.you.atMost) t.you.atMost = true;
        if (s.you.fromPools) t.you.fromPools = true;
        t.you.clamped = true;
      }
    }
  }
  const withAhead = scenarios.filter(s => s.ahead && s.ahead.sol != null).sort((a, b) => a.aheadCount - b.aheadCount);
  for (const t of withAhead) {
    for (const s of withAhead) {
      if (isSuperset(t, s) && t.ahead.sol < s.ahead.sol) t.ahead = { sol: s.ahead.sol, usd: s.ahead.usd, clamped: true };
    }
  }
  return scenarios;
}

// ctx: { mint, priceUsd, decimals, pools (qualifying), poolAddresses (Set), user (address or null),
//        userRaw (raw amount string or null), solUsd, poolsOk, quote (optional, for tests) }
export async function buildQueue(body, ctx) {
  const exclude = new Map([...(ctx.poolAddresses || [])].map(a => [a, 'pool']));
  if (ctx.user) exclude.set(ctx.user, 'you');
  const { rows, lastUpdatedAt } = holderRows(body, { priceUsd: ctx.priceUsd, decimals: ctx.decimals, exclude });
  const line = rows.filter(r => !r.excluded);
  const priced = line.filter(r => r.costKnown);
  const inProfit = line.filter(r => r.inProfit);
  const userRaw = BigInt(ctx.userRaw || 0);
  const userAmount = Number(userRaw) / 10 ** ctx.decimals;
  const vctx = { pools: ctx.pools, solUsd: ctx.solUsd, poolsOk: ctx.poolsOk, quote: ctx.quote };
  const poolMoney = (ctx.pools || []).reduce((acc, p) => {
    if (p.quoteSymbol === 'SOL') acc.sol += p.quoteBalance || 0; else acc.usdStable += p.quoteBalance || 0;
    return acc;
  }, { sol: 0, usdStable: 0 });
  poolMoney.usd = (ctx.solUsd ? poolMoney.sol * ctx.solUsd : 0) + poolMoney.usdStable;

  const out = {
    lastUpdatedAt, priceUsd: ctx.priceUsd, holders: rows,
    counts: { listed: rows.length, inLine: line.length, priced: priced.length, inProfit: inProfit.length, costUnknown: line.length - priced.length, excluded: rows.length - line.length },
    you: ctx.user || userRaw > 0n ? { address: ctx.user || null, amount: userAmount, amountRaw: userRaw.toString(), valueUsd: userAmount * ctx.priceUsd } : null,
    poolMoney,
    scenarios: [],
  };
  if (userRaw <= 0n) return out;

  const alone = await sellNow(ctx.mint, userRaw, ctx.decimals, vctx);
  out.you.sellAlone = alone;
  for (const s of SCENARIOS) {
    let ahead;
    if (s.key === 'profit') ahead = inProfit.slice().sort((a, b) => b.profitPct - a.profitPct);
    else if (s.key === 'bigger') ahead = line.filter(r => r.amount > userAmount).sort((a, b) => b.amount - a.amount);
    else ahead = [];
    const aheadRaw = ahead.reduce((acc, r) => acc + BigInt(r.amountRaw), 0n);
    const res = ahead.length ? await sellAfter(ctx.mint, aheadRaw, userRaw, ctx.decimals, vctx, alone) : alone;
    out.scenarios.push({
      key: s.key, label: s.label,
      aheadCount: ahead.length, aheadAmount: Number(aheadRaw) / 10 ** ctx.decimals,
      aheadAddresses: ahead.map(r => r.address),
      place: ahead.length + 1,
      you: { sol: res.sol, usd: res.usd, estimate: !!res.estimate, modelled: !!res.modelled, noMoney: !!res.noMoney, unknown: !!res.unknown, emptyAfter: !res.unknown && !!res.emptyAfter, ...(res.atMost || res.capped ? { atMost: true } : {}), ...(res.fromPools ? { fromPools: true } : {}) },
      ahead: ahead.length ? { sol: res.aheadSol ?? null, usd: res.aheadUsd ?? null } : null,
    });
  }
  clampSupersets(out.scenarios);
  return out;
}
