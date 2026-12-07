// Pools of a token: H (all pools, for the launch time and every SOL/USDC/USDT pool), G (reserves split by side
// for up to 10 of them), K (SOL price). Pools where our token is the quote side are skipped.
import { QUOTES, WSOL } from './config.mjs';
import { unix, median, nowSec } from './util.mjs';
import { getTokenPools, getPoolsMulti, getSolPrice } from './coingecko.mjs';
import { qualifyingPools } from './value.mjs';

// DEX ids as people write them, for "after it graduated to PumpSwap"
const DEX_NAMES = { pumpswap: 'PumpSwap', raydium: 'Raydium', 'raydium-cp': 'Raydium', 'raydium-clmm': 'Raydium', meteora: 'Meteora', 'meteora-damm-v2': 'Meteora', 'meteora-dlmm': 'Meteora', orca: 'Orca' };

// One SOL price for every USD figure of an analysis. CoinGecko's SOL price when it is fresh; otherwise the median
// SOL price the token's own SOL pools report; otherwise none (USD figures then show as unknown).
export function pickSolUsd(sol, pools) {
  if (sol && sol.usd > 0 && sol.fresh) return { usd: sol.usd, source: 'coingecko' };
  const fromPools = median(pools.filter(p => p.quote === WSOL && p.quotePriceUsd > 0).map(p => p.quotePriceUsd));
  if (fromPools) return { usd: fromPools, source: 'pools' };
  return { usd: null, source: null };
}

// ok is false when a pool read failed: then "no pool" or "no money" cannot be said as fact.
export async function loadPools(mint, tok, { now = nowSec() } = {}) {
  let ok = true;
  const [list, sol] = await Promise.all([
    getTokenPools(mint).catch(() => { ok = false; return null; }),
    getSolPrice({ now }).catch(() => null),
  ]);
  const all = [], cand = [], dexOf = new Map();
  let launchAt = null, launchDex = null;
  for (const p of list?.data || []) {
    const a = p.attributes || {}, rel = p.relationships || {};
    const base = String(rel.base_token?.data?.id || '').replace(/^solana_/, '');
    const quote = String(rel.quote_token?.data?.id || '').replace(/^solana_/, '');
    all.push(a.address);
    dexOf.set(a.address, String(rel.dex?.data?.id || ''));
    if (base !== mint) continue;
    const t = a.pool_created_at ? unix(a.pool_created_at) : null;
    if (t && (launchAt == null || t < launchAt)) { launchAt = t; launchDex = String(rel.dex?.data?.id || ''); }
    if (QUOTES[quote]) cand.push(a.address);
  }
  for (const d of tok?.data?.relationships?.top_pools?.data || []) {
    const id = String(d.id || '').replace(/^solana_/, '');
    if (id && !cand.includes(id)) cand.push(id);
  }
  const picks = cand.slice(0, 10);
  let pools = [];
  if (picks.length) {
    const multi = await getPoolsMulti(picks).catch(() => { ok = false; return null; });
    pools = qualifyingPools(multi, mint);
    for (const p of multi?.data || []) all.push(p.attributes?.address);
  }
  const { usd: solUsd, source: solSource } = pickSolUsd(sol, pools);
  // every SOL pool is valued at the same SOL price as the rest of the page
  for (const p of pools) if (p.quote === WSOL) p.quoteUsd = p.quoteBalance != null && solUsd ? p.quoteBalance * solUsd : null;
  pools.sort((x, y) => (y.quoteUsd || 0) - (x.quoteUsd || 0));
  const lp = tok?.data?.attributes?.launchpad_details;
  const completedAt = lp && lp.completed_at ? unix(lp.completed_at) : null;
  // When the earliest pool we can see opened at the launchpad's graduation, the true launch is not known (the
  // bonding curve pool is missing from the list, or CoinGecko dates it at the graduation): the time counts from
  // the graduation, and the page says so.
  const launchKind = launchAt != null && lp && lp.completed && completedAt != null && Math.abs(launchAt - completedAt) <= 120 ? 'graduation' : 'launch';
  return {
    ok, pools, poolAddresses: new Set(all.filter(Boolean)), launchAt, launchKind,
    // the pool it graduated to (the launchpad names it), else the earliest pool we saw
    launchDex: launchKind === 'graduation' ? DEX_NAMES[dexOf.get(lp.migrated_destination_pool_address)] || DEX_NAMES[launchDex] || null : null,
    solUsd, solSource,
    launchpad: lp ? { completed: !!lp.completed, completedAt: lp.completed_at || null } : null,
  };
}
export const loadPoolsPublic = loadPools;
