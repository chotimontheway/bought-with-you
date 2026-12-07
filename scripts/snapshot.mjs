// Runs the demo examples through the real pipeline and writes data/examples/*.json (the home page cards and
// their full results). Spends live CoinGecko calls for anything not cached.
//   node scripts/snapshot.mjs [--only blep,pois] [--record test/fixtures/replay/e2e.json.gz]
// --record also stores every external answer (CoinGecko, Solana RPC, Jupiter) for the end to end test.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = k => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : null; };
if (flag('record')) process.env.BWY_RECORD = path.resolve(flag('record'));

const { config, dirs } = await import('../src/config.mjs');
const { analyze, normalizeInput, resultId } = await import('../src/analyze.mjs');
const { usageScope } = await import('../src/coingecko.mjs');
const { flushUsage, getUsage, nowSec } = await import('../src/util.mjs');
const { recordMeta, saveRecording } = await import('../src/fixtures.mjs');
const { groupOf } = await import('../src/card.mjs');

export const DEMOS = [
  { slug: 'blep', story: 'Left holding the bag', home: true, wallet: 'J3ud5kYvukQw58htvCPr7Mg3Y4jQ3gNUqiLpxDjZP3ZK', mint: 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump', minute: Date.UTC(2026, 11, 5, 17, 9) / 1000 },
  { slug: 'pois', story: 'Sold a day in, then it ran', home: true, wallet: 'C8Han9VnbNGdx5sLeJKecsq44Be6juDcFUwWXoNpuYhU', mint: 'CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump', minute: Date.UTC(2026, 10, 17, 4, 43) / 1000 },
  { slug: 'pmc', story: 'Your crowd was bots', home: true, wallet: 'Fzdj34SxKNELhVjUHFkzGMKxnb28rx4ZALEvVAoZ99eT', mint: 'GviMXQYgpdkTZJix1WDUxyhx8z8BoTMGfwWMis27pump', minute: Date.UTC(2026, 11, 6, 10, 34) / 1000 },
  { slug: 'pois-top-holder', story: 'The biggest bag in line', home: false, wallet: 'GgbCFRHHAPv5i1fqt1D1buf8FPNA31oKrkZvXDyZymsT', mint: 'CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump', minute: Date.UTC(2026, 10, 17, 4, 43) / 1000 },
];

// one plain line for the card, from the numbers
export function cardLine(r) {
  const c = r.crowd;
  const bits = [`${c.size.toLocaleString('en-US')} others bought in the same minute.`];
  if (c.bots && c.bots * 2 >= c.followed) bits.push(`${c.bots} of the ${c.followed} we followed are bot-like.`);
  else if (c.people) bits.push(`${c.soldAll} of ${c.people} people sold everything.`);
  return bits.join(' ');
}

export function cardOf(d, r, order) {
  const groups = { ahead: 0, loss: 0, holding: 0, neutral: 0 };
  for (const w of r.crowd.wallets) if (!w.botLike) groups[groupOf(w)]++;
  return {
    order, slug: d.slug, story: d.story, home: d.home, wallet: r.wallet, mint: r.mint,
    symbol: r.token.symbol, name: r.token.name, image: r.token.image,
    minute: r.buy.minute, window: r.window.seconds, line: cardLine(r), headline: r.headline,
    preview: { ...groups, bots: r.crowd.bots, notFollowed: r.crowd.size - r.crowd.followed },
    path: `/r/${r.wallet}/${r.mint}/${r.buy.minute}?w=${r.window.seconds}`,
  };
}

const only = flag('only') ? new Set(flag('only').split(',')) : null;
const now = nowSec();
const metaDemos = [];
for (const d of DEMOS) {
  if (only && !only.has(d.slug)) continue;
  const inp = normalizeInput({ wallet: d.wallet, mint: d.mint, minute: d.minute, window: 60 }, config.cohortCap);
  const usage = { cg: 0, cached: 0, rpc: 0, jup: 0 };
  const t0 = Date.now();
  const r = await usageScope.run(usage, () => analyze(inp, { now }));
  r.id = resultId(inp);
  r.input = { wallet: inp.wallet, mint: inp.mint, buyTx: inp.buyTx, minute: inp.minute, window: inp.window, cap: inp.cap };
  r.usage = { cgCalls: usage.cg, cached: usage.cached, heliusCalls: usage.rpc, jupiterCalls: usage.jup };
  const out = { card: cardOf(d, r, DEMOS.indexOf(d) + 1), result: r };
  fs.writeFileSync(path.join(dirs.examples, `${d.slug}.json`), JSON.stringify(out, null, 1) + '\n');
  metaDemos.push({ slug: d.slug, input: r.input, now, id: r.id, expected: r });
  console.log(`${d.slug}: ${r.headline}\n  ${usage.cg} CoinGecko calls, ${usage.cached} cached, ${usage.rpc} RPC, ${usage.jup} Jupiter, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
recordMeta({ now, demos: metaDemos, recordedAt: new Date().toISOString() });
saveRecording();
flushUsage();
console.log('CoinGecko calls used (lifetime):', getUsage().total, 'of', config.cgLifetimeCap);
