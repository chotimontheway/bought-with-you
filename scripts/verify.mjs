// Read only spot check of the demo snapshots against live data (about 6 CoinGecko calls per demo, no cache for
// the crowd minute):
// the crowd in the buy minute, the token price, the holders in profit, the wallet's balance on Solana and what
// its bag pays now. Prints each number next to the snapshot value. Writes nothing except the usage counter and
// the disk cache. Exits with 1 when an exact value differs.
//   node scripts/verify.mjs [blep,pois,pmc]
import fs from 'node:fs';
import path from 'node:path';
import { dirs } from '../src/config.mjs';
import { cg, getToken, budgetProblem } from '../src/coingecko.mjs';
import { loadPools } from '../src/pools.mjs';
import { getCrowd } from '../src/crowd.mjs';
import { getMint, balances } from '../src/solana.mjs';
import { rawQuote } from '../src/jupiter.mjs';
import { holderRows } from '../src/queue.mjs';
import { flushUsage, getUsage } from '../src/util.mjs';

const only = process.argv[2] ? new Set(process.argv[2].split(',')) : new Set(['blep', 'pois', 'pmc']);
if (budgetProblem()) { console.log('The CoinGecko budget is used up; nothing checked.'); process.exit(1); }
const pct = (a, b) => (b ? `${(((a - b) / b) * 100).toFixed(1)} percent` : 'n/a');
let differences = 0;
const row = (label, snap, live, { exact = false, fmt = x => x } = {}) => {
  const same = exact ? snap === live : true;
  if (!same) differences++;
  console.log(`  ${label.padEnd(28)} snapshot ${String(fmt(snap)).padEnd(22)} live ${String(fmt(live)).padEnd(22)}${exact ? (same ? ' same' : ' DIFFERENT') : typeof snap === 'number' && typeof live === 'number' ? ` change ${pct(live, snap)}` : ''}`);
};

for (const f of fs.readdirSync(dirs.examples).filter(f => f.endsWith('.json')).sort()) {
  const ex = JSON.parse(fs.readFileSync(path.join(dirs.examples, f), 'utf8'));
  if (!only.has(ex.card.slug)) continue;
  const r = ex.result;
  console.log(`\n${ex.card.slug}: ${r.token.symbol}, snapshot as of ${new Date(r.asOf * 1000).toISOString()}`);
  // the crowd minute is in the past, so it must not change; read it again without the cache
  const crowd = await getCrowd(r.mint, r.window, { user: r.wallet, noCache: true }).catch(e => ({ error: e.message }));
  row('crowd size', r.crowd.size, crowd.size ?? crowd.error, { exact: true });
  const tok = await getToken(r.mint);
  const price = +tok?.data?.attributes?.price_usd;
  row('token price USD', r.token.priceUsd, price, { fmt: x => (typeof x === 'number' ? x.toPrecision(4) : x) });
  const th = await cg(`/onchain/networks/solana/tokens/${r.mint}/top_holders?holders=40&include_pnl_details=true`);
  // the same pool set the exit queue leaves out: every pool CoinGecko lists for the token, not only the SOL,
  // USDC and USDT ones (holderRows also leaves out holders labelled LP)
  const P = await loadPools(r.mint, tok);
  const exclude = new Map([...P.poolAddresses].map(a => [a, 'pool']));
  if (r.wallet) exclude.set(r.wallet, 'you');
  const live = holderRows(th, { priceUsd: price, decimals: r.token.decimals, exclude }).rows.filter(h => !h.excluded && h.inProfit).length;
  row('top 40 holders in profit', r.queue?.counts.inProfit ?? null, live);
  if (r.wallet) {
    const mi = await getMint(r.mint);
    const b = (await balances([r.wallet], r.mint, mi.program)).get(r.wallet);
    row('wallet balance (chain)', r.you.balance, b.ui, { exact: true });
    if (BigInt(b.raw) > 0n) {
      const q = await rawQuote(r.mint, b.raw, { slippageBps: 300 }).catch(e => ({ error: e.message }));
      row('sell now SOL (Jupiter)', r.you.sellNow?.sol ?? r.queue?.you?.sellAlone?.sol ?? null, q.outAmount ? +q.outAmount / 1e9 : q.error, { fmt: x => (typeof x === 'number' ? x.toFixed(4) : x) });
    }
  }
}
flushUsage();
console.log(`\n${differences ? differences + ' exact value(s) differ' : 'Every exact value matches'}. Prices and quotes move with the market. CoinGecko calls used (lifetime): ${getUsage().total}`);
process.exit(differences ? 1 : 0);
