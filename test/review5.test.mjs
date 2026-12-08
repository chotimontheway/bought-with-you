// Fixes from the fifth review: the exit queue keeps Jupiter's quote for the holders ahead when a bigger sale
// pays no more (Pois), a line with more holders ahead never pays more, concentrated pools in the rough model,
// a cache entry written while its window was open is read again once, buys too old to analyze are not listed,
// the share card keeps whole sentences, "at least" for a capped crowd, one followed wallet in the headline,
// the queue opens on a scenario with someone in it, a quote above spot is said plainly, the usage counter sees
// other processes, old result files are swept, and a token minute without a candle is priced from its trades.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-review5-'));
process.env.BWY_NO_DOTENV = '1';
process.env.BWY_DATA_DIR = dataDir;
process.env.COINGECKO_API_KEY = 'test-key-not-real';
delete process.env.BWY_FIXTURES; delete process.env.CG_FIXTURES;
const realFetch = globalThis.fetch;

const { qualifyingPools, sellAfter, fallbackSequence, realMoneySol } = await import('../src/value.mjs');
const { clampSupersets } = await import('../src/queue.mjs');
const { tokenTradesRange, sweepCache } = await import('../src/coingecko.mjs');
const { buysInAge } = await import('../src/server.mjs');
const { MAX_AGE } = await import('../src/analyze.mjs');
const { headline, queueSentence } = await import('../src/headline.mjs');
const { actionGet } = await import('../src/actions.mjs');
const { shareText, fitStats, sentencesOf, medianWords } = await import('../public/share.js');
const { defaultScenario, scenarioSentence, quoteAboveSpot } = await import('../public/queue.js');
const { getUsage, flushUsage, addUsage } = await import('../src/util.mjs');
const { getCrowd } = await import('../src/crowd.mjs');
const { dirs } = await import('../src/config.mjs');

test.after(() => { flushUsage(); globalThis.fetch = realFetch; fs.rmSync(dataDir, { recursive: true, force: true }); });

const WSOL = 'So11111111111111111111111111111111111111112';
const POIS = 'CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump';
const bundle = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, 'test/fixtures/replay/e2e.json.gz'))).toString('utf8'));
const keyOf = (...p) => crypto.createHash('sha1').update(JSON.stringify(p)).digest('hex');

test('exit queue, Pois (review case): Jupiter pays less for 1.5 A than for A; the holders ahead keep the Jupiter quote and the bag is never priced on a curve through its own small quote', async () => {
  // the Jupiter answers recorded with the snapshot of 2026-12-07 14:19 UTC (no quote of 0.9 A was taken then)
  const fx = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/pois-drained.json'), 'utf8'));
  const A = BigInt(fx.A), U = 223882240491n;
  assert.equal((+fx.quoteA.outAmount / 1e9).toFixed(4), '3427.9993');
  assert.equal((+fx.quoteB.outAmount / 1e9).toFixed(4), '3424.6404');
  const solUsd = 61.02;
  const pools = qualifyingPools(fx.poolsMulti, POIS).map(p => (p.quote === WSOL ? { ...p, quoteUsd: p.quoteBalance * solUsd } : p)).sort((x, y) => y.quoteUsd - x.quoteUsd);
  const alone = { sol: 7.506659527, usd: 458.05636433754, estimate: false };
  const answers = { [fx.A]: fx.quoteA, [fx.B]: fx.quoteB };
  const quote = async (m, amt) => { const v = answers[String(amt)]; if (!v) throw new Error('not recorded ' + amt); return v; };
  const ctx = { pools, solUsd, poolsOk: true, quote, spotSol: 0.002036846206 / solUsd };
  const r = await sellAfter(POIS, A, U, 6, ctx, alone);
  close(r.aheadSol, 3427.999331275, 1e-6);
  // the old answer was 0.3047 SOL (18.60 USD) from a curve through the bag's own quote and A. The quotes here do
  // not have a pool curve's shape (B pays less than A), so the share comes from the rough model over every
  // pool's composition: a rough estimate, never 0, never "empty" while 480 SOL of real money stays in the pools
  const real = realMoneySol(pools, solUsd);
  assert.equal(r.fromPools, true); assert.equal(r.estimate, true); assert.equal(r.emptyAfter, false);
  assert.ok(r.sol > 0.01 && r.sol < 0.3047385166341883 / 2, String(r.sol));
  assert.ok(r.sol <= 0.98 * (real - r.aheadSol));
  // a quote of 0.9 A does not make noisy quotes usable: still the pool model
  answers[String(A - A / 10n)] = { outAmount: String(3400e9) };
  const b = await sellAfter(POIS, A, U, 6, ctx, alone);
  close(b.sol, r.sol, 1e-12); assert.equal(b.fromPools, true); assert.equal(b.atMost, undefined);
});

test('exit queue, Pois (recorded snapshot): the bigger group never pays the bag more, nor takes less, than the group inside it', () => {
  const d = (bundle.meta.demos || []).find(x => x.slug === 'pois');
  const sc = d.expected.queue.scenarios;
  const profit = sc.find(s => s.key === 'profit'), bigger = sc.find(s => s.key === 'bigger');
  assert.ok(profit.aheadAddresses.every(a => bigger.aheadAddresses.includes(a)), 'the bigger group holds the group in profit');
  assert.ok(bigger.you.sol <= profit.you.sol + 1e-12);
  assert.ok(bigger.ahead.sol >= profit.ahead.sol - 1e-9);
  // the share after them is a small fraction of selling alone; the quotes this deep were noise, so it comes
  // from the pool model and is marked as a rough estimate, and the pools are not "empty" with money left
  const first = sc.find(s => s.key === 'first');
  assert.ok(profit.you.usd < 0.05 * first.you.usd, String(profit.you.usd));
  assert.equal(profit.you.estimate, true); assert.equal(profit.you.emptyAfter, false);
});

test('sellAfter: quotes without the shape of a pool curve are noise: the pool model gives a rough share, or it is unknown; never 0 and "empty" from a flat quote', async () => {
  const pools = [{ address: 'p', dex: 'meteora', quote: WSOL, quoteSymbol: 'SOL', quoteBalance: 100, baseBalance: 1e6, priceQuote: 1e-4, quotePriceUsd: 100 }];
  // every size pays the same 5 SOL: the old code read the last tenth of A as paying nothing and said "empty for
  // you" with 95 SOL still in the pool
  const flat = await sellAfter(POIS, 3000000000000n, 1000000n, 6, { pools, solUsd: 100, quote: async () => ({ outAmount: '5000000000' }) }, { sol: 0.5, estimate: true });
  assert.ok(flat.sol > 0, String(flat.sol)); assert.equal(flat.emptyAfter, false); assert.equal(flat.estimate, true); assert.equal(flat.fromPools, true);
  assert.equal(flat.atMost, undefined);
  close(flat.aheadSol, 5, 1e-9);
  // review case Pois: 0.9 A pays more than A (3,781.1065 against 3,780.0276 SOL) and 1.5 A pays 3,795.4214 SOL
  const A = 516318445864422n, U = 223882240491n;
  const pays = { [String(A - A / 10n)]: 3781.1065, [String(A)]: 3780.0276, [String(A + A / 10n)]: 3788.2, [String(A + A / 2n)]: 3795.4214 };
  const quote = async (m, amt) => { if (!(String(amt) in pays)) throw new Error('not quoted ' + amt); return { outAmount: String(Math.round(pays[String(amt)] * 1e9)) }; };
  // about 4,330 SOL of real money: the holders ahead leave about 12.7 percent of it
  const pois = [
    { address: 'm', dex: 'meteora', quote: WSOL, quoteSymbol: 'SOL', quoteBalance: 2944.22, baseBalance: 2789101, priceQuote: 3.6368e-5, quotePriceUsd: 61.3 },
    { address: 'ps', dex: 'pumpswap', quote: WSOL, quoteSymbol: 'SOL', quoteBalance: 1101.68, baseBalance: 30008714, priceQuote: 3.6368e-5, quotePriceUsd: 61.3 },
    { address: 'u', dex: 'meteora', quote: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', quoteSymbol: 'USDC', quoteBalance: 17000, baseBalance: 203906, priceQuote: 2.21e-3, quotePriceUsd: 1 },
  ];
  const real = realMoneySol(pois, 61.3);
  assert.ok((real - 3780.0276) / real > 0.1);
  const r = await sellAfter(POIS, A, U, 6, { pools: pois, solUsd: 61.3, quote }, { sol: 8.479, estimate: false });
  assert.equal(r.emptyAfter, false); assert.ok(r.sol > 0, String(r.sol));
  assert.equal(r.estimate, true); assert.equal(r.fromPools, true); assert.equal(r.modelled, true);
  // review case top holder: 1.1 A pays more per token than the last tenth of A did (a curve never does): noise too
  const pays2 = { [String(A - A / 10n)]: 3754.84, [String(A)]: 3763.06, [String(A + A / 10n)]: 3778.07, [String(A + A / 2n)]: 3790 };
  const r2 = await sellAfter(POIS, A, U, 6, { pools: pois, solUsd: 61.3, quote: async (m, amt) => ({ outAmount: String(Math.round(pays2[String(amt)] * 1e9)) }) }, { sol: 8.479, estimate: false });
  assert.equal(r2.fromPools, true); assert.equal(r2.estimate, true);
  // with no pool to model, noisy quotes leave the share unknown
  const u = await sellAfter(POIS, A, U, 6, { pools: [], solUsd: 61.3, quote }, { sol: 8.479, estimate: false });
  assert.equal(u.unknown, true); assert.equal(u.sol, null);
  // a missing quote is no shape either
  delete pays[String(A + A / 10n)];
  const m = await sellAfter(POIS, A, U, 6, { pools: pois, solUsd: 61.3, quote }, { sol: 8.479, estimate: false });
  assert.equal(m.fromPools, true);
});

test('sellAfter: "empty for you" comes only from the real money the holders ahead leave (under 2 percent)', async () => {
  const pools = [{ address: 'p', dex: 'pumpswap', quote: WSOL, quoteSymbol: 'SOL', quoteBalance: 100, baseBalance: 1e6, priceQuote: 1e-4, quotePriceUsd: 100 }];
  const at = take => async (m, amt) => ({ outAmount: String(Math.round(take * (Number(amt) / 3e12) ** 0.3 * 1e9)) });
  // quotes with a curve's shape at drained depth: a rough estimate, and not empty with 3 percent left
  const r = await sellAfter(POIS, 3000000000000n, 1000000000n, 6, { pools, solUsd: 100, quote: at(97) }, { sol: 0.5, estimate: false });
  assert.equal(r.emptyAfter, false); assert.equal(r.estimate, true); assert.equal(r.fromPools, undefined);
  const e = await sellAfter(POIS, 3000000000000n, 1000000000n, 6, { pools, solUsd: 100, quote: at(98.5) }, { sol: 0.5, estimate: false });
  assert.equal(e.emptyAfter, true);
  assert.ok(e.sol <= 0.98 * 1.5 + 1e-9);
});

test('the bigger group ahead takes at least what the smaller group inside it takes', () => {
  const sc = [
    { key: 'profit', aheadCount: 2, aheadAddresses: ['a', 'b'], you: { sol: 0.05, usd: 3, atMost: true }, ahead: { sol: 3428, usd: 209177 } },
    { key: 'bigger', aheadCount: 3, aheadAddresses: ['a', 'b', 'c'], you: { sol: 0.0143, usd: 0.87 }, ahead: { sol: 3408, usd: 207954 } },
  ];
  clampSupersets(sc);
  assert.equal(sc[1].ahead.sol, 3428); assert.equal(sc[1].ahead.clamped, true);
  assert.equal(sc[0].ahead.sol, 3428); assert.equal(sc[0].ahead.clamped, undefined);
  assert.equal(sc[1].you.sol, 0.0143);
});

test('a scenario with every holder of another one ahead (and more) never pays the user more', () => {
  const sc = [
    { key: 'profit', aheadCount: 2, aheadAddresses: ['a', 'b'], you: { sol: 0.3, usd: 18, estimate: true } },
    { key: 'bigger', aheadCount: 3, aheadAddresses: ['a', 'b', 'c'], you: { sol: 0.9, usd: 54, estimate: false } },
    { key: 'first', aheadCount: 0, aheadAddresses: [], you: { sol: 7.5, usd: 458, estimate: false } },
  ];
  clampSupersets(sc);
  assert.equal(sc[1].you.sol, 0.3); assert.equal(sc[1].you.clamped, true); assert.equal(sc[1].you.estimate, true);
  assert.equal(sc[0].you.sol, 0.3); assert.equal(sc[0].you.clamped, undefined);
  // not a superset: left alone
  const other = [
    { key: 'profit', aheadCount: 2, aheadAddresses: ['a', 'b'], you: { sol: 0.3 } },
    { key: 'bigger', aheadCount: 2, aheadAddresses: ['a', 'c'], you: { sol: 0.9 } },
  ];
  clampSupersets(other);
  assert.equal(other[1].you.sol, 0.9);
  // after them can never pay more than selling first (nobody ahead)
  const first = [
    { key: 'profit', aheadCount: 1, aheadAddresses: ['a'], you: { sol: 0.1135 } },
    { key: 'first', aheadCount: 0, aheadAddresses: [], you: { sol: 0.1132 } },
  ];
  clampSupersets(first);
  assert.equal(first[0].you.sol, 0.1132);
});

test('rough model: a concentrated pool holding more money than p x is as deep as its real money at today\'s price', () => {
  // the Pois Meteora pool: 2,610 SOL real against p x of 225 SOL
  const pool = { dex: 'meteora', baseBalance: 6843603.107806, quoteBalance: 2610.098283752, priceQuote: 0.0000329132152 };
  const [out] = fallbackSequence(pool, [223882.240491], 0);
  const x = pool.quoteBalance / pool.priceQuote;
  close(out, pool.quoteBalance * 223882.240491 / (x + 223882.240491), 1e-9);
  // the old reading (Y = p x = 225 SOL on 6.8M tokens) paid about 7.1 SOL; the real depth pays close to spot
  assert.ok(out > 7.2 && out < 223882.240491 * pool.priceQuote);
});

test('cache: an answer stored while its window was open is read again once the window is final, then kept', async () => {
  let calls = 0;
  const trade = i => ({ type: 'trade', attributes: { block_number: 100 + i, block_timestamp: '2026-01-01T10:00:1' + i + 'Z', tx_hash: 'tx' + i, tx_from_address: 'w' + i, kind: 'buy', from_token_address: WSOL, to_token_address: 'MINT', from_token_amount: '1', to_token_amount: '100', volume_in_usd: '1' } });
  globalThis.fetch = async () => { calls++; const n = calls === 1 ? 1 : 3; return new Response(JSON.stringify({ data: Array.from({ length: n }, (_, i) => trade(i)), meta: {} }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const from = Date.UTC(2026, 0, 1, 10, 0) / 1000, to = from + 59;
  const a = await tokenTradesRange('MINT', from, to, { now: to + 30 });
  assert.equal(a.trades.length, 1); assert.equal(calls, 1);
  // the entry was written 30 s after the window, inside the hour CoinGecko may still be indexing it
  for (const f of fs.readdirSync(dirs.cg)) { const p = path.join(dirs.cg, f); const j = JSON.parse(fs.readFileSync(p, 'utf8')); j.at = (to + 30) * 1000; fs.writeFileSync(p, JSON.stringify(j)); }
  const b = await tokenTradesRange('MINT', from, to, { now: to + 2 * 3600 });
  assert.equal(b.trades.length, 3, 'read again, not the early answer');
  assert.equal(calls, 2);
  // the new entry was written after the window became final: served from disk from now on
  const c = await tokenTradesRange('MINT', from, to, { now: to + 3 * 3600 });
  assert.equal(c.trades.length, 3); assert.equal(calls, 2);
  globalThis.fetch = realFetch;
});

test('buys older than an analysis accepts are never listed or picked', () => {
  const now = Date.UTC(2026, 11, 7) / 1000;
  const buys = [{ t: now - MAX_AGE - 5 * 86400, usd: 900 }, { t: now - MAX_AGE + 1800, usd: 800 }, { t: now - 86400, usd: 10 }];
  const kept = buysInAge(buys, now);
  assert.deepEqual(kept.map(b => b.usd), [10], 'the 205 day old buy and the one inside the last hour of margin are gone');
});

test('share card: whole sentences only, at the largest size where they fit', () => {
  const c = { people: 13, soldAll: 12, medianMinutesToExit: 11, medianExitMultiple: 0.77, medianSellers: 12 };
  const parts = sentencesOf(medianWords(c));
  assert.deepEqual(parts, ['Half were out within 11 minutes.', 'The median seller got back 0.77x.']);
  // a fake measure: 30 characters per line at 24 px, more at smaller sizes
  let size = 24;
  const wrap = t => { const per = Math.floor(30 * 24 / size); const out = []; for (let i = 0; i < t.length; i += per) out.push(t.slice(i, i + per)); return out; };
  const stats = ['12 of the 13 people we followed sold everything.', ...parts, '9 trading bots counted apart.'];
  const fit = fitStats(stats, 360, 500, s => { size = s; }, wrap);
  // every line drawn belongs to a sentence drawn whole
  const drawn = fit.lines.join('');
  for (const st of stats) assert.ok(drawn.includes(st) || !drawn.includes(st.slice(0, 12)), st);
  assert.ok(fit.lines.length * fit.lh <= 500 - 360 + fit.lh);
  // the old card ended "... The median seller" with the multiple cut off
  assert.ok(!/The median seller$/.test(fit.lines[fit.lines.length - 1]));
});

test('a capped crowd is "at least" in the share text and the Blink, like the headline', () => {
  const r = { id: 'x'.repeat(20), wallet: 'W', mint: 'M', token: { symbol: 'BIG' }, window: { seconds: 60 }, crowd: { size: 2999, capped: true, people: 0, soldAll: 0 } };
  assert.match(shareText(r, 'https://example.org/r'), /^I bought BIG in the same minute as at least 2,999 other wallets\./);
  assert.match(shareText({ ...r, wallet: null }, 'u'), /^At least 2,999 wallets bought BIG/);
  assert.match(actionGet(r).description, /^At least 3,000 wallets bought BIG/);
  assert.match(actionGet({ ...r, crowd: { ...r.crowd, capped: false } }).description, /^3,000 wallets bought BIG/);
});

test('headline: one followed wallet is "it", never "We followed all 1: 0 have"', () => {
  const base = { token: { symbol: 'Pois' }, buy: { t: 1792570080, minutesAfterLaunch: null }, window: { seconds: 900 }, wallet: null, you: null, tokenOnly: null };
  const one = headline({ ...base, crowd: { size: 1, followed: 1, people: 1, soldAll: 0, bots: 0 } }).sentence;
  assert.match(one, /We followed it: it has not sold everything\./);
  assert.doesNotMatch(one, /all 1|0 have/);
  assert.match(headline({ ...base, crowd: { size: 1, followed: 1, people: 1, soldAll: 1, bots: 0, medianMinutesToExit: 3, medianExitMultiple: 1.2, medianSellers: 1 } }).sentence, /We followed it: it has sold everything\./);
  assert.match(headline({ ...base, crowd: { size: 4, followed: 4, people: 4, soldAll: 0, bots: 0 } }).sentence, /We followed all 4: none have sold everything\./);
  assert.match(headline({ ...base, crowd: { size: 3, followed: 3, people: 1, soldAll: 0, bots: 2 } }).sentence, /The one person has not sold everything\./);
});

test('exit queue opens on every bigger holder when nobody is in profit', () => {
  const q = s => ({ scenarios: [{ key: 'profit', aheadCount: s }, { key: 'bigger', aheadCount: 17 }, { key: 'first', aheadCount: 0 }] });
  assert.equal(defaultScenario(q(0)), 'bigger');
  assert.equal(defaultScenario(q(3)), 'profit');
  assert.equal(defaultScenario({ scenarios: [{ key: 'profit', aheadCount: 0 }, { key: 'bigger', aheadCount: 0 }] }), 'profit');
  assert.equal(defaultScenario(null), 'profit');
});

test('a sale quoted above the bag\'s value at the last price is said as about the same, not as paying more', () => {
  const q = { you: { amount: 4759067.461846, valueUsd: 6.769667727515067, sellAlone: { usd: 6.94 } }, scenarios: [] };
  assert.equal(quoteAboveSpot(q, 6.91), true);
  assert.equal(quoteAboveSpot(q, 6.5), false);
  const sc = { key: 'profit', aheadCount: 1, you: { usd: 6.91, sol: 0.1132, estimate: false } };
  const s = scenarioSentence({ ...q, sentence: null }, sc, 'PMC');
  assert.equal(s, "If the 1 holder in profit sells first, your bag of PMC sells for about 6.91 USD, about the same as its value at today's price (6.77 USD; the price moved a little between that read and the live quote).");
  assert.doesNotMatch(s, /\(6\.77 USD at today's price\) sells for about 6\.91/);
  assert.match(queueSentence({ ...q, scenarios: [sc] }, 'PMC'), /sells for about 6\.91 USD, about the same as its value at today's price/);
  // below the value: the usual wording
  assert.match(scenarioSentence({ ...q, sentence: null }, { ...sc, you: { usd: 3, sol: 0.05 } }, 'PMC'), /your bag of PMC \(6\.77 USD at today's price\) sells for about 3\.00 USD/);
});

test('the usage counter sees calls another process flushed', async () => {
  const before = getUsage().total;
  const file = path.join(dataDir, 'usage.json');
  const u = JSON.parse(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '{}');
  const d = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify({ ...u, total: (u.total || 0) + 18, month: d.slice(0, 7), cg: (u.cg || 0) + 18, day: d.slice(0, 10), cgDay: (u.cgDay || 0) + 18 }));
  await new Promise(r => setTimeout(r, 3200));
  assert.equal(getUsage().total, before + 18);
  addUsage('cg', 0);
});

test('stored results older than RESULTS_MAX_DAYS are swept, newer ones kept', () => {
  fs.mkdirSync(dirs.results, { recursive: true });
  const oldF = path.join(dirs.results, 'a'.repeat(20) + '.json'), newF = path.join(dirs.results, 'b'.repeat(20) + '.json');
  fs.writeFileSync(oldF, '{}'); fs.writeFileSync(newF, '{}');
  const t = (Date.now() - 40 * 86400e3) / 1000;
  fs.utimesSync(oldF, t, t);
  sweepCache(14, 30);
  assert.equal(fs.existsSync(oldF), false);
  assert.equal(fs.existsSync(newF), true);
});

test('the crowd gives the window\'s volume weighted buy price (a minute with no candle is priced from it)', async () => {
  const MINT = 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump';
  const t0 = Date.UTC(2026, 0, 2, 10, 0) / 1000;
  const tr = (i, w, kind, tok, usd) => ({ type: 'trade', attributes: { block_number: 10 + i, block_timestamp: new Date((t0 + i) * 1000).toISOString().replace('.000Z', 'Z'), tx_hash: 't' + i, tx_from_address: w, kind,
    from_token_address: kind === 'buy' ? WSOL : MINT, to_token_address: kind === 'buy' ? MINT : WSOL, from_token_amount: String(kind === 'buy' ? 1 : tok), to_token_amount: String(kind === 'buy' ? tok : 1), volume_in_usd: String(usd), price_to_in_usd: '0', price_from_in_usd: '0', pool_address: 'P', pool_dex: 'pump-fun' } });
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [tr(1, 'a', 'buy', 1000, 10), tr(2, 'b', 'buy', 3000, 60), tr(3, 'a', 'sell', 500, 7)], meta: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
  const c = await getCrowd(MINT, { from: t0, to: t0 + 59 }, { now: t0 + 30, noCache: true });
  globalThis.fetch = realFetch;
  assert.equal(c.size, 2);
  close(c.avgBuyPriceUsd, 70 / 4000, 1e-12);
});

function close(a, b, tol = 1e-6) { assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} vs ${b}`); }
