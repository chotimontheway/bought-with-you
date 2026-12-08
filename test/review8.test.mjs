// Fixes from the eighth review: a pool estimate that hit the cap is "at most" all the real money, never
// "likely low"; the README demo figures match the saved examples; a held bag with later buys says the queue line
// includes them; seller dots sit on the price line's clock; y ticks reach the data; percent tags only at the front
// and the extremes; plain words for a server error with no message of ours; the picker's "Show all" button is not
// hidden by the crowd table's rule; the share dialog always shows "Copy Blink link". No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-review8-'));
process.env.BWY_DATA_DIR = dir;
process.env.BWY_NO_DOTENV = '1';
process.env.COINGECKO_API_KEY = '';
globalThis.fetch = async () => { throw new Error('no network in this test'); };
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const fx = name => JSON.parse(read('test/fixtures/' + name));
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} vs ${b}`);
const { qualifyingPools, fallbackPool, sellNow, sellAfter, estimateWords } = await import('../src/value.mjs');
const { NoRoute } = await import('../src/jupiter.mjs');
const { buildQueue } = await import('../src/queue.mjs');
const H = await import('../src/headline.mjs');
const { queueBag } = await import('../src/analyze.mjs');
const { sellAt, yTicks, yLowOf, fmtTick } = await import('../public/timeline.js');
const Q = await import('../public/queue.js');
const { ApiError } = await import('../public/ui.js');
const BLEP = 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump';
const noRoute = async () => { throw new NoRoute('No route'); };

test('a pool estimate that hit the cap is "at most" all the real SOL, never "likely low" (review case: 700M Blep, no route)', async () => {
  const pools = qualifyingPools(fx('pools-multi-blep.json'), BLEP);
  const pool = fallbackPool(pools);
  const big = await sellNow(BLEP, '700000000000000', 6, { pools, solUsd: 60, quote: noRoute });
  assert.equal(big.estimate, true); assert.equal(big.capped, true); assert.equal(big.reason, 'no route');
  close(big.sol, 0.98 * pool.quoteBalance);
  const words = estimateWords(big);
  assert.match(words, /at most all the real SOL in the pool/);
  assert.match(words, /Jupiter could not route this sale/);
  assert.doesNotMatch(words, /likely low/);
  // a small bag after a timeout is under the cap: the one case that stays "likely low"
  const small = await sellNow(BLEP, '1609722639243', 6, { pools, solUsd: 60, quote: async () => { throw new Error('timed out'); } });
  assert.equal(small.capped, undefined);
  assert.match(estimateWords(small), /likely low/);
  // a small bag with no route: it may not go through, and it is never called low
  const smallNo = await sellNow(BLEP, '1609722639243', 6, { pools, solUsd: 60, quote: noRoute });
  assert.equal(smallNo.capped, undefined);
  assert.match(estimateWords(smallNo), /may not go through/);
  assert.doesNotMatch(estimateWords(smallNo), /likely low/);

  // the headline says "at most" for a held bag and for "if you had held it"
  const base = { wallet: 'W', token: { symbol: 'Blep' }, crowd: { size: 0 }, buy: { t: 1796490540, minutesAfterLaunch: null }, window: { seconds: 60 } };
  const held = H.headline({ ...base, you: { fate: 'holding', usdIn: 100, sellNow: big } }).sentence;
  assert.match(held, new RegExp(`If you sell now you get at most ${H.fmtUsd(big.usd).replace('.', '\\.')}, all the real money in the pool\\.`));
  assert.doesNotMatch(held, /about|rough estimate/);
  const sold = H.headline({ ...base, you: { fate: 'sold_all', usdIn: 100, usdOut: 50, minutesToExit: 5, ifYouHeld: big } }).sentence;
  assert.match(sold, /selling now would get you at most .* all the real money in the pool\./);

  // the exit queue: selling first is "at most" too, and so is the bag's leg of a fallback after the holders ahead
  const priceUsd = pool.priceQuote * 60;
  const q = await buildQueue(fx('top-holders-blep.json'), { mint: BLEP, priceUsd, decimals: 6, pools, poolAddresses: new Set(pools.map(p => p.address)), user: null, userRaw: '700000000000000', solUsd: 60, poolsOk: true, quote: noRoute });
  const first = q.scenarios.find(s => s.key === 'first');
  assert.equal(first.you.atMost, true); assert.equal(first.you.estimate, true);
  assert.match(Q.scenarioSentence(q, first, 'Blep'), /at most about/);
  const after = await sellAfter(BLEP, '1000000000000', '700000000000000', 6, { pools, solUsd: 60, quote: noRoute });
  assert.equal(after.estimate, true); assert.equal(after.capped, true);
  // the answer card and the sell dialog read the same flags (no "likely low" next to a capped number)
  const app = read('public/app.js');
  assert.match(app, /sn\.capped \? term\(/);
  assert.match(read('public/sell.js'), /q\.atMost \? 'at most' : 'about'/);
  assert.match(read('src/server.mjs'), /v\.capped \? \{ atMost: true \}.*message: estimateWords\(v\)/);
});

test('the README demo figures are the ones saved in data/examples', () => {
  const md = read('README.md');
  const ex = slug => JSON.parse(read(`data/examples/${slug}.json`)).result;
  const bullet = name => { const line = md.split('\n').find(l => l.startsWith(`- **`) && l.includes(`(${name}).**`)); assert.ok(line, `README has a bullet for ${name}`); return line; };
  const has = (line, needle, what) => assert.ok(line.includes(needle), `${what}: README should say "${needle}"`);
  const blep = ex('blep'), pois = ex('pois'), pmc = ex('pmc');
  // the snapshot time: the latest "as of" of the three
  const asOf = new Date(Math.max(blep.asOf, pois.asOf, pmc.asOf) * 1000).toISOString();
  has(md, `snapshot of ${asOf.slice(0, 10)}, ${asOf.slice(11, 16)} UTC`, 'snapshot time');

  const b = bullet('Blep'), by = blep.you, bc = blep.crowd;
  has(b, `paid ${H.fmtUsd(by.usdIn)}`, 'Blep paid');
  has(b, `${bc.size} other wallets`, 'Blep crowd');
  has(b, `followed ${bc.followed} of them`, 'Blep followed');
  has(b, H.botWords(bc, 'Blep'), 'Blep bots');
  has(b, `Of the ${bc.people} people left, ${bc.soldAll} have sold everything`, 'Blep people');
  has(b, `${H.durWith(bc.medianMinutesToExit, 'out after')} with ${H.fmtMultiple(bc.medianExitMultiple)}`, 'Blep median');
  has(b, `sells for about ${H.fmtUsd(by.sellNow.usd)} now (${H.fmtSol(by.sellNow.sol)})`, 'Blep sell now');
  has(b, `${(100 * (1 - by.sellNow.usd / by.usdIn)).toFixed(1)}% less`, 'Blep loss');
  has(b, `kept about ${H.fmtUsd(by.ifYouSoldWithThem.usd)}`, 'Blep with the median seller');

  const p = bullet('Pois'), py = pois.you, pc = pois.crowd;
  has(p, `${pc.size} other wallets`, 'Pois crowd');
  has(p, `${pc.bots} of them were bot-like`, 'Pois bots');
  has(p, `paid ${H.fmtUsd(py.usdIn)}`, 'Pois paid');
  has(p, `about ${H.fmtUsd(py.usdOut)} ${H.durWith(py.minutesToExit, 'after')}`, 'Pois sold');
  has(p, `about ${H.fmtUsd(py.ifYouHeld.usd)}`, 'Pois held to now');
  has(p, `${pois.queue.counts.inProfit} of the top holders are in profit`, 'Pois holders in profit');
  has(p, `about ${H.fmtUsd(pois.queue.scenarios.find(s => s.key === 'profit').you.usd)}`, 'Pois after the holders in profit');

  const m = bullet('PMC'), my = pmc.you, mc = pmc.crowd;
  has(m, `${mc.size} other wallets`, 'PMC crowd');
  has(m, `${mc.bots} of them are bot-like`, 'PMC bots');
  has(m, H.twoSellersWords(mc.sellerResults, { verb: false }), 'PMC sellers');
  has(m, `paid ${H.fmtUsd(my.usdIn)}`, 'PMC paid');
  has(m, `sells for about ${H.fmtUsd(my.sellNow.usd)} now`, 'PMC sell now');
});

test('a held bag with later buys: the queue line uses all of it and says so (holding and sold part)', () => {
  const hold = queueBag({ fate: 'holding', tokIn: 1000, left: 1000, balance: 5000, balanceRaw: '5000000000' }, 0.01, 6);
  assert.equal(hold.userRaw, '5000000000'); assert.equal(hold.otherBuys, true); assert.equal(hold.hypothetical, false);
  const part = queueBag({ fate: 'sold_part', tokIn: 1000, left: 600, balance: 5600, balanceRaw: '5600000000' }, 0.01, 6);
  assert.equal(part.userRaw, '5600000000'); assert.equal(part.otherBuys, true);
  // the same bag, give or take rounding, is just the bag
  assert.equal(queueBag({ fate: 'holding', tokIn: 1000, left: 1000, balance: 1010, balanceRaw: '1010000000' }, 0.01, 6).otherBuys, false);
  assert.equal(queueBag({ fate: 'sold_part', tokIn: 1000, left: 600, balance: 600, balanceRaw: '600000000' }, 0.01, 6).otherBuys, false);
  const q = { you: { amount: 5000, otherBuys: true, bagFate: 'holding', valueUsd: 50 }, scenarios: [] };
  assert.match(H.otherBuysWords(q, 'Blep'), /^This wallet holds 5,000 Blep now, more than the bag from that minute \(it bought more later\)/);
  assert.match(Q.otherBuysWords(q, 'Blep'), /^This wallet holds 5,000\.00 Blep now, more than the bag from that minute/);
});

test('seller dots sit on the price line clock (time since the buy minute), not on each wallet\'s own time held', () => {
  const minute = 1796553240;
  assert.equal(sellAt({ endT: minute + 750, minutesToExit: 12.27 }, minute), 750);
  // sold before the buy minute (a 15 minute window): drawn before it, not 30 s after
  assert.equal(sellAt({ endT: minute - 248, minutesToExit: 2 }, minute), -248);
  // an old result without the sale time falls back to the time held
  assert.equal(sellAt({ endT: null, minutesToExit: 2 }, minute), 120);
  // on the Blep demo (1 minute window) the two clocks differ by less than a minute, and the dots use the sale time
  const r = JSON.parse(read('data/examples/blep.json')).result;
  const sellers = r.crowd.wallets.filter(w => w.fate === 'sold_all' && w.endT != null);
  assert.ok(sellers.length > 10);
  for (const w of sellers) {
    assert.equal(sellAt(w, r.buy.minute), w.endT - r.buy.minute);
    assert.ok(Math.abs(sellAt(w, r.buy.minute) - w.minutesToExit * 60) < 60);
  }
});

test('y ticks reach below the lowest data point (review cases: Pois down to 0.3x, Blep down to 0.02x), desktop and phone', () => {
  for (const ph of [216, 156]) {
    const ticks = (lo, hi) => {
      const yLo = yLowOf(lo), yHi = Math.log2(hi * 1.18);
      const Y = v => 34 + (1 - (Math.log2(v) - yLo) / (yHi - yLo)) * ph;
      const t = yTicks(yLo, yHi, Y, lo);
      // ticks stay apart, and every one is inside the plot
      for (let i = 1; i < t.length; i++) assert.ok(Math.abs(Y(t[i]) - Y(t[i - 1])) >= 14, `${t} too close`);
      for (const v of t) assert.ok(Math.log2(v) >= yLo && Math.log2(v) <= yHi);
      return t;
    };
    for (const [lo, hi] of [[0.3, 12], [0.02, 1.6], [0.0031, 1.3], [0.45, 2.2]]) {
      const t = ticks(lo, hi);
      assert.ok(Math.min(...t) <= lo, `lowest tick ${Math.min(...t)} above the data ${lo} (plot ${ph} px)`);
      assert.ok(t.includes(1), '1x is always a tick');
      // every tick has its own label, and none reads "0x"
      const labels = t.map(fmtTick);
      assert.equal(new Set(labels).size, labels.length, labels.join(' '));
      assert.ok(!labels.includes('0x'), labels.join(' '));
    }
  }
});

test('tick labels keep their digits', () => {
  assert.deepEqual([0.001, 0.002, 0.005, 0.01, 0.02, 0.25, 1, 2, 10, 1000].map(fmtTick), ['0.001x', '0.002x', '0.005x', '0.01x', '0.02x', '0.25x', '1x', '2x', '10x', '1000x']);
});

test('percent tags only at the front of the line and on the extremes', () => {
  const items = Array.from({ length: 21 }, (_, i) => ({ tagged: true, pct: [452, -96, 30, 12, 8, 700, -20, 5, 3, 1, 2, 4, 6, 7, 9, 10, 11, 13, 14, 15, 16][i] }));
  const keep = Q.tagIndexes(items);
  assert.deepEqual([...keep].sort((a, b) => a - b), [0, 1, 2, 5]);
  // the user's own token and untagged tokens never get one
  assert.deepEqual([...Q.tagIndexes([{}, { tagged: false, pct: 9 }, { tagged: true, pct: 3 }])], [2]);
});

test('a server error with no message of ours reads as plain words, never a status code', () => {
  for (const status of [500, 502, 503, 0]) {
    const e = new ApiError(status, null);
    assert.doesNotMatch(e.message, /\d{3}|Request failed/);
    assert.match(e.message, /Our server had a problem/);
    assert.equal(e.status, status);
  }
  assert.equal(new ApiError(503, { error: 'CoinGecko is busy.' }).message, 'CoinGecko is busy.');
  assert.doesNotMatch(new ApiError(400, '<html>').message, /\d{3}/);
});

test('the picker\'s "Show all" button is not hidden by the crowd table\'s mobile rule, and the share dialog always shows "Copy Blink link"', () => {
  const app = read('public/app.js'), css = read('public/styles.css'), share = read('public/share.js');
  const cls = app.match(/const more = h\('button', \{ type: 'button', class: '([^']+)'/);
  assert.ok(cls, 'the picker builds a "Show all" button');
  for (const c of cls[1].split(' ')) {
    if (c === 'btn' || c.startsWith('btn-')) continue;
    assert.doesNotMatch(css, new RegExp(`(^|[\\s,}])\\.${c}\\s*\\{[^}]*display:\\s*none`, 'm'), `.${c} is hidden by a CSS rule`);
  }
  // shown on every run; on a local run it is off, with the reason next to it
  assert.match(share, /dl, cp, blinkBtn, blinkNote/);
  assert.match(share, /disabled: local/);
});
