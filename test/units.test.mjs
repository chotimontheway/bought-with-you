// Time windows, amounts, addresses, the value model, the exit queue and the copy helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { nowFloor, nowTo, crowdWindow, backWindows, forwardWindows, isoMinute, toRaw, MAX_SPAN, SPAN, minuteOf, seededRandom, sample } from '../src/util.mjs';
import { ata, base58Decode, base58Encode, isOnCurve, isPubkey, decodeTxKeys } from '../src/solana.mjs';
import { qualifyingPools, fallbackPool, fallbackOut, fallbackSequence, sellNow, sellAfter, fitCurve, fitCurveSpot, afterOnCurve, realMoneySol } from '../src/value.mjs';
import { buildQueue, holderRows } from '../src/queue.mjs';
import { fmtUsd, fmtSol, fmtDuration, durWith, fmtUtc, headline, queueSentence } from '../src/headline.mjs';
import { durWith as durWithUi } from '../public/ui.js';
import { TOKEN_PROGRAM, TOKEN_2022 } from '../src/config.mjs';
import { priceAt, timingOf, sinceWords } from '../src/analyze.mjs';
import { gunzipSync } from 'node:zlib';

const fx = name => JSON.parse(fs.readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8'));
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} vs ${b}`);
const DASH = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);
const BLEP = 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump';
const PMC = 'GviMXQYgpdkTZJix1WDUxyhx8z8BoTMGfwWMis27pump';

// Section: windows
test('nowFloor rounds down to 10 minutes and steps one minute back, so `to` is never in the future', () => {
  const now = Date.UTC(2026, 11, 7, 8, 37, 12) / 1000;
  assert.equal(nowFloor(now), Date.UTC(2026, 11, 7, 8, 29) / 1000);
  assert.ok(nowFloor(now) < now);
  assert.equal(nowFloor(Date.UTC(2026, 11, 7, 8, 30) / 1000), Date.UTC(2026, 11, 7, 8, 29) / 1000);
  // trades use the start of the previous minute: recent, and never in the future
  assert.equal(nowTo(now), Date.UTC(2026, 11, 7, 8, 36) / 1000);
  assert.ok(nowTo(now) < now - 60);
});

test('crowd windows: the buy minute for 60 s, centred for 5 and 15 minutes, never in the future', () => {
  const minute = Date.UTC(2026, 11, 5, 17, 9) / 1000;
  const now = minute + 86400;
  assert.deepEqual(crowdWindow(minute, 60, now), { from: minute, to: minute + 59, seconds: 60 });
  assert.deepEqual(crowdWindow(minute, 300, now), { from: minute - 120, to: minute + 179, seconds: 300 });
  assert.deepEqual(crowdWindow(minute, 900, now), { from: minute - 420, to: minute + 479, seconds: 900 });
  assert.equal(crowdWindow(minute, 123, now).seconds, 60);
  // a window that has not ended is cut at the last finished second and marked open
  assert.deepEqual(crowdWindow(minute, 900, minute + 100), { from: minute - 420, to: minute + 99, seconds: 900, open: true, end: minute + 479 });
  // the buy minute itself, a few seconds after it ended, is complete (the server accepts it)
  assert.deepEqual(crowdWindow(minute, 60, minute + 70), { from: minute, to: minute + 59, seconds: 60 });
  assert.equal(crowdWindow(minute, 300, minute + 150).open, true);
  assert.equal(crowdWindow(minute, 300, minute + 150).to, minute + 149);
  assert.equal(minuteOf(minute + 37), minute);
});

test('back windows: contiguous, under 30 days each, at least 180 days, fixed borders so old windows keep their cache key', () => {
  const now = Date.UTC(2026, 11, 7, 8, 37) / 1000;
  const w = backWindows(now);
  assert.ok(w.length === 7 || w.length === 8);
  assert.equal(w[0].to, nowTo(now));
  for (const x of w) { assert.ok(x.to - x.from < MAX_SPAN && x.to > x.from); assert.equal(x.from % 60, 0); assert.equal(x.to % 60, 0); }
  // borders are shared: CoinGecko reads `to` as an instant, so nothing falls between two windows
  for (let i = 1; i < w.length; i++) { assert.equal(w[i].to, w[i - 1].from); assert.equal(w[i].from % SPAN, 0); }
  assert.ok(now - w[w.length - 1].from >= 180 * 86400);
  // a minute later (and a day later) every window but the newest is the same
  for (const later of [now + 60, now + 86400]) {
    const v = backWindows(later);
    assert.notEqual(v[0].to, w[0].to);
    assert.deepEqual(v.slice(1), w.slice(1));
  }
  // right after a border the newest window is short, and 7 windows still reach back 180 days
  const edge = 20 * SPAN + 600;
  const e = backWindows(edge);
  assert.equal(e[0].from, 20 * SPAN);
  assert.ok(edge - e[e.length - 1].from >= 180 * 86400);
  // `to` right on a border never makes an empty newest window
  const onBorder = backWindows(20 * SPAN + 60);
  assert.ok(onBorder[0].to > onBorder[0].from);
});

test('forward windows stop at nowTo and at most 6 windows (180 days)', () => {
  const now = Date.UTC(2026, 11, 7, 8, 37) / 1000;
  const recent = forwardWindows(now - 3600 * 5, now);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].to, nowTo(now));
  const old = forwardWindows(now - 100 * 86400, now);
  assert.equal(old.length, 4);
  const oldest = forwardWindows(now - 179 * 86400, now);
  assert.equal(oldest.length, 6);
  assert.equal(oldest[oldest.length - 1].to, nowTo(now));
  assert.equal(forwardWindows(now - 179 * 86400, now, 3).length, 3);
  for (const x of old) assert.ok(x.to - x.from < MAX_SPAN && x.to <= nowTo(now));
  assert.equal(old[1].from, old[0].to);
  assert.equal(isoMinute(Date.UTC(2026, 11, 5, 17, 9, 37) / 1000), '2026-12-05T17:09');
});

test('toRaw converts decimal strings without floating point', () => {
  assert.equal(toRaw('1609722.639243', 6), 1609722639243n);
  assert.equal(toRaw('33787919.430191', 6), 33787919430191n);
  assert.equal(toRaw('1', 9), 1000000000n);
  assert.equal(toRaw('0.1234567891', 9), 123456789n);
  assert.equal(toRaw('abc', 6), 0n);
  assert.equal(toRaw('1e-6', 6), 1n);
});

test('seeded sample is deterministic and fair in size', () => {
  const a = Array.from({ length: 125 }, (_, i) => 'w' + i);
  const s1 = sample(a, 60, seededRandom('seed')), s2 = sample(a, 60, seededRandom('seed'));
  assert.deepEqual(s1, s2);
  assert.equal(new Set(s1).size, 60);
  assert.notDeepEqual(s1, sample(a, 60, seededRandom('other')));
});

// Section: Solana
test('associated token account vectors (Token-2022 and SPL), checked on chain during the probe', () => {
  assert.equal(ata('J3ud5kYvukQw58htvCPr7Mg3Y4jQ3gNUqiLpxDjZP3ZK', BLEP, TOKEN_2022), 'DSgXqo1yTu9szTH5V4MWUmxs1e37hrb6ysL14vmT9tLi');
  assert.equal(ata('GgbCFRHHAPv5i1fqt1D1buf8FPNA31oKrkZvXDyZymsT', 'CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump', TOKEN_PROGRAM), '3PV6GvMjEVDp8A8cDfMgWsLtb2aet6VfyDqpBAx5G13P');
});

test('base58 round trip, pubkey check and curve test', () => {
  const k = 'J3ud5kYvukQw58htvCPr7Mg3Y4jQ3gNUqiLpxDjZP3ZK';
  assert.equal(base58Encode(base58Decode(k)), k);
  assert.equal(base58Decode('11111111111111111111111111111111').length, 32);
  assert.equal(isPubkey(k), true);
  assert.equal(isPubkey('0OIl'), false);
  assert.equal(isPubkey('1111111111111111111111111111111111111111111'), false);
  assert.equal(isOnCurve(k), true);
  assert.equal(isOnCurve('DSgXqo1yTu9szTH5V4MWUmxs1e37hrb6ysL14vmT9tLi'), false);
});

test('a real unsigned Jupiter swap decodes: v0 message, fee payer is the wallet', () => {
  const b = JSON.parse(gunzipSync(fs.readFileSync(new URL('./fixtures/replay/swap.json.gz', import.meta.url))));
  const swap = Object.values(b.jup).find(v => v && v.swapTransaction);
  const k = decodeTxKeys(swap.swapTransaction);
  assert.equal(k.messageFirstByte, 0x80);
  assert.equal(k.version, 0);
  assert.equal(k.feePayer, b.meta.swap.wallet);
  assert.ok(k.keys.includes(b.meta.swap.wallet));
  assert.equal(k.header.requiredSignatures, 1);
});

// Section: value model
test('qualifying pools skip pools where our token is the quote side', () => {
  const pools = qualifyingPools(fx('pools-multi-blep.json'), BLEP);
  assert.equal(pools.length, 1);
  assert.equal(pools[0].address, 'BEPEw8otwKV7fd1Lj1pyARjdaLiAAdZhMcjTknUzSdNb');
  assert.equal(pools[0].quoteSymbol, 'SOL');
  close(pools[0].quoteBalance, 9.855564216);
  close(pools[0].baseBalance, 786514107.448413);
});

test('fallback model: Y = p x on PumpSwap (Y = min(p x, yReal) elsewhere), payout never above 0.98 yReal; Blep numbers', () => {
  const p = fallbackPool(qualifyingPools(fx('pools-multi-blep.json'), BLEP));
  assert.equal(p.dex, 'pumpswap');
  // p x is about 27.29 SOL while the pool really holds 9.86 SOL: PumpSwap trades on the p x curve (Jupiter
  // follows it and has no route past the real SOL), so Y = p x and only the payout is capped
  assert.ok(p.priceQuote * p.baseBalance > 27);
  const out = fallbackOut(p, 1609722.639243);
  // hand check: 27.2853 * d' / (786514107.448413 + d'), d' = 1609722.639243 * 0.9875
  const d = 1609722.639243 * 0.9875;
  close(out, p.priceQuote * 786514107.448413 * d / (786514107.448413 + d));
  // review case: before, the cap at the real SOL gave 0.0199 SOL, about 2.8 times under Jupiter's 0.0553
  assert.equal(out.toFixed(4), '0.0550');
  // any other pool keeps the cap at the real money: Y = 9.86
  const other = { ...p, dex: 'meteora' };
  close(fallbackOut(other, 1609722.639243), 9.855564216 * d / (786514107.448413 + d));
  assert.equal(fallbackOut(other, 1609722.639243).toFixed(4), '0.0199');
  assert.ok(fallbackOut(p, 1e15) <= 0.98 * p.quoteBalance + 1e-12);
  const [a, u] = fallbackSequence(p, [200e6, 1609722.639243]);
  assert.ok(u < out, 'selling after someone else pays less');
  assert.ok(a + u <= 0.98 * p.quoteBalance);
});

test('the value model never reads reserve_in_usd, base_token_liquidity_usd or FDV', () => {
  const body = fx('pools-multi-blep.json');
  const read = new Set();
  const spy = { data: body.data.map(p => ({ ...p, attributes: new Proxy(p.attributes, { get(t, k) { read.add(k); return t[k]; } }) })) };
  const pools = qualifyingPools(spy, BLEP);
  fallbackOut(fallbackPool(pools), 1e6);
  for (const k of ['reserve_in_usd', 'total_reserve_in_usd', 'base_token_liquidity_usd', 'fdv_usd', 'market_cap_usd']) assert.equal(read.has(k), false, k);
});

test('sellNow: Jupiter quote first, the pool estimate when Jupiter fails, nothing when no pool has money', async () => {
  const pools = qualifyingPools(fx('pools-multi-blep.json'), BLEP);
  const quote = async () => ({ outAmount: '55288921', otherAmountThreshold: '53630254', priceImpactPct: '0.031', routePlan: [{ swapInfo: { label: 'Pump.fun Amm' } }] });
  const live = await sellNow(BLEP, '1609722639243', 6, { pools, solUsd: 62, quote });
  assert.equal(live.estimate, false); close(live.sol, 0.055288921); close(live.usd, 0.055288921 * 62); assert.deepEqual(live.route, ['Pump.fun Amm']); close(live.priceImpactPct, 3.1);
  const fb = await sellNow(BLEP, '1609722639243', 6, { pools, solUsd: 62, quote: async () => { throw new Error('down'); } });
  assert.equal(fb.estimate, true); assert.equal(fb.sol.toFixed(4), '0.0550');
  // no pool to estimate from and Jupiter failed (timeout, busy): unknown, never "no money"
  const none = await sellNow(BLEP, '1000', 6, { pools: [], solUsd: 62, quote: async () => { throw new Error('timed out'); } });
  assert.equal(none.unknown, true); assert.equal(none.noMoney, undefined); assert.equal(none.sol, null); assert.equal(none.usd, null);
  // the pools exist but hold no money, the pool reads worked, and Jupiter found no route: no money, as a fact
  const empty = pools.map(p => ({ ...p, quoteBalance: 0 }));
  const noRoute = async () => { const e = new Error('No route'); e.noRoute = true; throw e; };
  const dry = await sellNow(BLEP, '1000', 6, { pools: empty, solUsd: 62, poolsOk: true, quote: noRoute });
  assert.equal(dry.noMoney, true); assert.equal(dry.sol, 0);
  // the same, but a pool read failed: unknown
  const unread = await sellNow(BLEP, '1000', 6, { pools: empty, solUsd: 62, poolsOk: false, quote: noRoute });
  assert.equal(unread.unknown, true);
  // no route and no SOL/USDC/USDT pool at all (a token that trades against another coin): unknown
  const otherQuote = await sellNow(BLEP, '1000', 6, { pools: [], solUsd: 62, poolsOk: true, quote: noRoute });
  assert.equal(otherQuote.unknown, true);
  // an estimate only run never asks Jupiter
  let asked = 0;
  const est = await sellNow(BLEP, '1609722639243', 6, { pools, solUsd: 62, estimateOnly: true, quote: async () => { asked++; return {}; } });
  assert.equal(asked, 0); assert.equal(est.estimate, true); assert.equal(est.sol.toFixed(4), '0.0550');
  const zero = await sellNow(BLEP, '0', 6, { pools, solUsd: 62, quote });
  assert.equal(zero.nothing, true);
});

test('sellAfter: one curve fitted to two live quotes past the holders ahead, never the difference of two split route quotes', async () => {
  const pools = qualifyingPools(fx('pools-multi-blep.json'), BLEP);
  // a constant product pool: x = 5e8 tokens, y = 10 SOL (raw amounts with 6 decimals)
  const X = 5e8, Y = 10;
  const cp = d => Y * d / (X + d);
  const asked = [];
  const quote = async (m, amt) => { asked.push(amt); return { outAmount: String(Math.round(cp(Number(amt) / 1e6) * 1e9)), otherAmountThreshold: '0', priceImpactPct: '0', routePlan: [] }; };
  const A = 3e8, U = 2e6;
  const r = await sellAfter(BLEP, BigInt(A * 1e6), BigInt(U * 1e6), 6, { pools, solUsd: 100, quote });
  close(r.sol, cp(A + U) - cp(A), 1e-6);
  close(r.aheadSol, cp(A), 1e-6);
  assert.equal(r.estimate, false); assert.equal(r.modelled, true); assert.equal(r.emptyAfter, false);
  // A, B = A + A / 2, 0.9 A (the bound) and 1.1 A (the shape check) were quoted: A + U never is (U is small next
  // to A), and the bag's own quote takes no part in the share
  assert.deepEqual(asked.map(String), [String(A * 1e6), String(A * 1.5 * 1e6), String(A * 0.9 * 1e6), String(A * 1.1 * 1e6)]);
  // on one curve the last tenth of A pays more per token than anything past A, so the bound never decides
  assert.equal(r.atMost, undefined);
  // the bag's quote passed in is reused
  asked.length = 0;
  const alone = { sol: cp(U), usd: cp(U) * 100, estimate: false };
  const r2 = await sellAfter(BLEP, BigInt(A * 1e6), BigInt(U * 1e6), 6, { pools, solUsd: 100, quote }, alone);
  close(r2.sol, r.sol, 1e-9); assert.equal(asked.length, 4);
  // a bag bigger than half of A: B = A + U, so the answer is exactly quote(A + U) minus quote(A)
  asked.length = 0;
  const big = await sellAfter(BLEP, BigInt(A * 1e6), BigInt(2e8 * 1e6), 6, { pools, solUsd: 100, quote }, { sol: cp(2e8), estimate: false });
  close(big.sol, cp(A + 2e8) - cp(A), 1e-6);
  assert.equal(String(asked[1]), String((A + 2e8) * 1e6));
  // quotes that say a bigger sale pays no more fall back to the rough pool estimate
  const flat = await sellAfter(BLEP, 529128896488430n, 223882240491n, 6, { pools, solUsd: 62, quote: async () => ({ outAmount: String(3600256929954) }) }, { sol: 8.643035028, usd: 535, estimate: false });
  assert.equal(flat.estimate, true);
  // with no live quote of the bag, the spot price stands in
  const spot = await sellAfter(BLEP, BigInt(A * 1e6), BigInt(U * 1e6), 6, { pools, solUsd: 100, quote, spotSol: Y / X }, { sol: 0.01, estimate: true });
  close(spot.sol, cp(A + U) - cp(A), 1e-6);
  // Jupiter fails: both legs come from the pool model, in order
  const fb = await sellAfter(BLEP, 700000000000000n, 1609722639243n, 6, { pools, solUsd: 100, quote: async () => { throw new Error('No route'); } });
  assert.equal(fb.estimate, true);
  assert.ok(fb.sol < fallbackOut(fallbackPool(pools), 1609722.639243));
  // quotes no curve can pass through (a bigger sale paying less) fall back to the pool model, never a made up 0
  const bad = await sellAfter(BLEP, BigInt(A * 1e6), BigInt(U * 1e6), 6, { pools, solUsd: 100, quote: async () => ({ outAmount: '1000' }) }, { sol: 1, estimate: false });
  assert.equal(bad.estimate, true);
});

test('sellAfter on several pools (review case, Pois top holder): what selling more after A adds, capped by the real money', async () => {
  // Pois pools from the snapshot: 3,729.77 SOL and 15,593.73 USDC of real money, about 3,981 SOL at 62.03
  const pools = [
    { address: 'p1', dex: 'meteora', quote: 'So11111111111111111111111111111111111111112', quoteSymbol: 'SOL', quoteBalance: 2619.966, baseBalance: 4471563, priceQuote: 6.9e-6, quotePriceUsd: 62.03 },
    { address: 'p2', dex: 'pumpswap', quote: 'So11111111111111111111111111111111111111112', quoteSymbol: 'SOL', quoteBalance: 1109.807, baseBalance: 29662500, priceQuote: 6.9e-6, quotePriceUsd: 62.03 },
    { address: 'p3', dex: 'meteora', quote: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', quoteSymbol: 'USDC', quoteBalance: 15593.731, baseBalance: 350164, priceQuote: 4.3e-4, quotePriceUsd: 1 },
  ];
  close(realMoneySol(pools, 62.03), 3729.773 + 15593.731 / 62.03, 1e-3);
  // live Jupiter quotes measured by the review: A = 490,185,066 Pois pays 3,406.2 SOL, 1.25 A pays 3,427.9 SOL;
  // between and past them the quotes follow a saturating curve through those points
  const A = 490185066, U = 33798598.063725;
  const pts = [[0, 0], [U, 937.747], [A, 3406.2], [1.25 * A, 3427.9], [1.5 * A, 3445.5]];
  const jup = d => { for (let i = 1; i < pts.length; i++) if (d <= pts[i][0]) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i]; return y0 + (y1 - y0) * (d - x0) / (x1 - x0); } return pts[pts.length - 1][1]; };
  const quote = async (m, amt) => ({ outAmount: String(Math.round(jup(Number(amt) / 1e6) * 1e9)) });
  const r = await sellAfter(BLEP, BigInt(Math.round(A * 1e6)), BigInt(Math.round(U * 1e6)), 6, { pools, solUsd: 62.03, quote }, { sol: 937.747, usd: 58168, estimate: false });
  // the old curve through the bag's own quote and A said 46.09 SOL; Jupiter adds about 5 SOL for this bag
  assert.ok(r.sol > 2 && r.sol < 10, String(r.sol));
  assert.equal(r.emptyAfter, false);
  // never more than the real money left after A, and "empty for you" from the real money
  const thin = pools.map(p => ({ ...p, quoteBalance: p.quoteBalance * 0.86 }));
  const t = await sellAfter(BLEP, BigInt(Math.round(A * 1e6)), BigInt(Math.round(U * 1e6)), 6, { pools: thin, solUsd: 62.03, quote }, { sol: 937.747, usd: 58168, estimate: false });
  assert.ok(t.sol <= Math.max(0, realMoneySol(thin, 62.03) - 3406.2) + 1e-9);
  assert.equal(t.emptyAfter, true);
});

test('fitCurve: through two sales of a constant product pool it finds the pool; bad pairs give null', () => {
  const X = 1e6, Y = 50, cp = d => Y * d / (X + d);
  const c = fitCurve(1e4, cp(1e4), 4e5, cp(4e5));
  close(c.x, X, 1e-9); close(c.y, Y, 1e-9);
  // order does not matter
  close(fitCurve(4e5, cp(4e5), 1e4, cp(1e4)).x, X, 1e-9);
  assert.equal(fitCurve(1e4, 1, 4e5, 1), null, 'more tokens for the same SOL');
  assert.equal(fitCurve(1e4, 1, 4e5, 40), null, 'no price impact');
  assert.equal(fitCurve(1e4, 0, 4e5, 3), null);
  const sp = fitCurveSpot(4e5, cp(4e5), Y / X);
  close(sp.x, X, 1e-9);
  const after = afterOnCurve(c, 9e5, 1e4);
  close(after.sol, cp(9e5 + 1e4) - cp(9e5), 1e-9);
  close(after.left, Y - cp(9e5), 1e-9);
});

test('timing against the crowd needs a real gap, not only a ratio', () => {
  // review case (MEME): 0.833 minutes against a median of 0.375 is the same time, not "held on longer"
  assert.equal(timingOf(0.833, 0.375), 'with');
  assert.equal(timingOf(1527.4, 2.9), 'after');
  assert.equal(timingOf(0.5, 30), 'before');
  assert.equal(timingOf(10, 12), 'with');
  assert.equal(timingOf(null, 3), null);
  assert.equal(timingOf(3, 0), null);
});

// Section: exit queue
test('exit queue on real PMC holders: LP and pool addresses left out, in profit decided by price above average buy', async () => {
  const body = fx('top-holders-pmc.json');
  const holders = body.data.attributes.holders;
  const lp = holders.find(h => h.label === 'LP');
  assert.ok(lp, 'the list has an LP row');
  const priceUsd = 0.0000026;
  const userRaw = '4759067461846';
  const calls = [];
  const quote = async (m, amt) => { calls.push(amt); return { outAmount: String(Math.round(Number(amt) / 1e6 * 4)), otherAmountThreshold: '0', priceImpactPct: '0', routePlan: [] }; };
  const someHolder = holders.find(h => h.label !== 'LP').address;
  const q = await buildQueue(body, { mint: PMC, priceUsd, decimals: 6, pools: [{ quoteSymbol: 'SOL', quoteBalance: 12.1 }], poolAddresses: new Set([someHolder]), user: 'Fzdj34SxKNELhVjUHFkzGMKxnb28rx4ZALEvVAoZ99eT', userRaw, solUsd: 61, quote });
  const inLine = q.holders.filter(h => !h.excluded);
  assert.ok(!inLine.some(h => h.label === 'LP'));
  assert.ok(!inLine.some(h => h.address === someHolder));
  assert.equal(q.holders.find(h => h.address === someHolder).excluded, 'pool');
  const expectedProfit = holders.filter(h => h.label !== 'LP' && h.address !== someHolder && h.average_buy_price_usd != null && +h.average_buy_price_usd > 0 && priceUsd > +h.average_buy_price_usd);
  assert.equal(q.counts.inProfit, expectedProfit.length);
  const s1 = q.scenarios.find(s => s.key === 'profit');
  assert.equal(s1.aheadCount, expectedProfit.length);
  assert.equal(s1.place, expectedProfit.length + 1);
  const sumRaw = expectedProfit.reduce((a, h) => a + toRaw(h.amount, 6), 0n);
  close(s1.aheadAmount, Number(sumRaw) / 1e6);
  // you get quote(A + U) - quote(A)
  close(s1.you.sol, (Math.round(Number(sumRaw + BigInt(userRaw)) / 1e6 * 4) - Math.round(Number(sumRaw) / 1e6 * 4)) / 1e9);
  // scenario 2 includes holders with unknown cost that hold more than you
  const s2 = q.scenarios.find(s => s.key === 'bigger');
  const bigger = holders.filter(h => h.label !== 'LP' && h.address !== someHolder && +h.amount > 4759067.461846);
  assert.equal(s2.aheadCount, bigger.length);
  assert.ok(q.holders.some(h => !h.costKnown && !h.excluded), 'the fixture has holders with unknown cost');
  const s3 = q.scenarios.find(s => s.key === 'first');
  assert.equal(s3.aheadCount, 0); assert.equal(s3.place, 1);
  close(q.poolMoney.sol, 12.1);
});

test('exit queue without a user amount lists holders but no scenarios; null cost holders are never in profit', async () => {
  const q = await buildQueue(fx('top-holders-blep.json'), { mint: BLEP, priceUsd: 1, decimals: 6, pools: [], poolAddresses: new Set(), user: null, userRaw: null, solUsd: 60 });
  assert.equal(q.scenarios.length, 0);
  assert.equal(q.you, null);
  for (const h of q.holders) if (!h.costKnown) assert.equal(h.inProfit, false);
  const { rows } = holderRows({ data: { attributes: { holders: [{ rank: 1, address: 'x', amount: '5', average_buy_price_usd: null }] } } }, { priceUsd: 1, decimals: 6 });
  assert.equal(rows[0].inProfit, false);
});

// Section: copy
test('number formats follow the copy rules', () => {
  assert.equal(fmtUsd(141.4436), '141.44 USD');
  assert.equal(fmtUsd(2388.97), '2,389 USD');
  assert.equal(fmtUsd(78781.2), '78,781 USD');
  assert.equal(fmtSol(0.0552771), '0.0553 SOL');
  assert.equal(fmtSol(952.664), '952.66 SOL');
  assert.equal(fmtDuration(0.4), 'under a minute');
  // never 'out after under a minute'
  for (const dw of [durWith, durWithUi]) {
    assert.equal(dw(0.5, 'after'), 'within a minute');
    assert.equal(dw(0, 'by'), 'within a minute');
    assert.equal(dw(5, 'after'), 'after 5 minutes');
    assert.equal(dw(381, 'by'), 'by 6 hours');
  }
  assert.equal(fmtDuration(9.6), '10 minutes');
  assert.equal(fmtDuration(1), '1 minute');
  assert.equal(fmtDuration(381), '6 hours');
  assert.equal(fmtDuration(8613), '6 days');
  assert.equal(fmtUtc(Date.UTC(2026, 11, 5, 17, 9, 37) / 1000), 'Dec 5, 17:09 UTC');
});

test('headline variants read as plain sentences', () => {
  const base = { wallet: 'W', token: { symbol: 'Blep' }, buy: { t: Date.UTC(2026, 11, 5, 17, 9, 37) / 1000, usd: 141.44, minutesAfterLaunch: 31.65 }, window: { seconds: 60 } };
  const crowd = { size: 125, followed: 60, bots: 6, people: 54, soldAll: 50, medianMinutesToExit: 12.05, medianExitMultiple: 0.761 };
  const h = headline({ ...base, crowd, you: { fate: 'holding', usdIn: 141.44, sellNow: { usd: 3.38 } } }).sentence;
  assert.equal(h, 'You and 125 others bought Blep in the same minute (Dec 5, 17:09 UTC, 32 minutes after launch). We followed 60 of them and left out 6 trading bots. Of the 54 people, 50 have sold everything. Half the sellers were out within 12 minutes; the median result was 0.76x back. You paid 141.44 USD. If you sell now you get about 3.38 USD.');
  const empty = headline({ ...base, crowd: { size: 0 }, you: null }).sentence;
  assert.match(empty, /^Nobody else bought Blep in the same minute as you/);
  assert.match(empty, /Try a 5 minute window\.$/);
  const sold = headline({ ...base, crowd, you: { fate: 'sold_all', usdIn: 161.18, usdOut: 118.69, minutesToExit: 2947, timing: 'before', ifYouHeld: { usd: 1764.3 } } }).sentence;
  assert.match(sold, /already sold this bag for 118\.69 USD, after 2 days\. You were out before most of the crowd\. If you had held it, selling now would get you about 1,764 USD\.$/);
  // as of a save (examples, results opened later, link previews): never "now"
  const at = Date.UTC(2026, 11, 7, 16, 46) / 1000;
  assert.match(headline({ ...base, crowd, you: { fate: 'holding', usdIn: 141.44, sellNow: { usd: 3.38 } } }, { savedAt: at }).sentence, /You paid 141\.44 USD\. Selling it at the save \(Dec 7, 16:46 UTC\) would have got you about 3\.38 USD\.$/);
  assert.match(headline({ ...base, crowd, you: { fate: 'sold_all', usdIn: 161.18, usdOut: 118.69, minutesToExit: 2947, timing: 'before', ifYouHeld: { usd: 1764.3 } } }, { savedAt: at }).sentence, /If you had held it, selling at the save \(Dec 7, 16:46 UTC\) would have got you about 1,764 USD\.$/);
  assert.match(headline({ ...base, wallet: null, crowd, you: null, tokenOnly: { multipleNow: 0.5 } }, { savedAt: at }).sentence, /A 100 USD buy from that minute was worth about 50\.00 USD at the save \(Dec 7, 16:46 UTC\)\.$/);
  for (const y of [{ fate: 'holding', usdIn: 5, sellNow: { noMoney: true } }, { fate: 'holding', usdIn: 5, sellNow: { unknown: true } }, { fate: 'unknown', passedThrough: true, balance: 10 }]) assert.doesNotMatch(headline({ ...base, crowd, you: y }, { savedAt: at }).sentence, /\bnow\b|right now|today/);
  // the median time and the median result are two facts, never one seller
  assert.match(headline({ ...base, crowd: { ...crowd, medianSellers: 30 }, you: null }).sentence, /Of the 30 sellers whose whole exit we saw, half were out within 12 minutes; the median result was 0\.76x back\./);
  const allSold = headline({ ...base, crowd: { size: 16, followed: 16, bots: 11, people: 5, soldAll: 5, medianMinutesToExit: 381, medianExitMultiple: 0.99 }, you: { fate: 'holding', usdIn: 2388.97, sellNow: { usd: 12.15 } } }).sentence;
  assert.match(allSold, /We followed all 16 and left out 11 trading bots\. Of the 5 people, all 5 have sold everything\./);
  const noMoney = headline({ ...base, crowd, you: { fate: 'holding', usdIn: 5, sellNow: { noMoney: true } } }).sentence;
  assert.match(noMoney, /cannot be sold for anything/);
  // a failed quote is not "no money"
  const unknownQ = headline({ ...base, crowd, you: { fate: 'holding', usdIn: 5, sellNow: { unknown: true, sol: null, usd: null } } }).sentence;
  assert.match(unknownQ, /We could not get a sell quote for it right now\.$/);
  assert.doesNotMatch(unknownQ, /cannot be sold/);
  // counted from the graduation when the bonding curve pool is not seen
  const grad = headline({ ...base, buy: { ...base.buy, minutesAfterLaunch: 418 * 1440, since: sinceWords({ launchKind: 'graduation', launchDex: 'PumpSwap' }) }, crowd, you: null }).sentence;
  assert.match(grad, /418 days after trading opened on PumpSwap\)/);
  for (const s of [h, empty, sold, allSold, noMoney, unknownQ, grad]) assert.ok(!DASH.test(s) && !/--/.test(s));
});

test('queue sentence for a held bag, a sold bag, and nobody in profit', () => {
  const q = { you: { valueUsd: 78781, sellAlone: { usd: 58000 } }, scenarios: [{ key: 'profit', aheadCount: 38, you: { usd: 630, emptyAfter: false } }] };
  assert.equal(queueSentence(q, 'Pois'), "If the 38 holders in profit sell first, your bag of Pois (78,781 USD at today's price) sells for about 630.00 USD.");
  assert.match(queueSentence({ ...q, you: { ...q.you, hypothetical: true } }, 'Pois'), /^You sold this bag\. Had you kept it/);
  assert.match(queueSentence({ ...q, scenarios: [{ key: 'profit', aheadCount: 0, you: {} }] }, 'Pois'), /^No holder in the top 40 is in profit/);
  // the bag from that minute was sold, the wallet still holds tokens from other buys: the sentence says so
  const other = queueSentence({ ...q, you: { ...q.you, amount: 33787919.43, otherBuys: true, bagFate: 'sold_all' } }, 'Pois');
  assert.equal(other, "You sold the bag from that minute, but this wallet still holds 33,787,919 Pois from other buys. If the 38 holders in profit sell first, those tokens (78,781 USD at today's price) sell for about 630.00 USD.");
  // an unknown quote gives no sentence (the page falls back to its own words)
  assert.equal(queueSentence({ ...q, scenarios: [{ key: 'profit', aheadCount: 38, you: { usd: null, unknown: true } }] }, 'Pois'), null);
});

test('exit queue: a failed quote is unknown, never an empty pool', async () => {
  const body = fx('top-holders-pmc.json');
  const pools = qualifyingPools(fx('pools-multi-blep.json'), BLEP).map(p => ({ ...p, quoteBalance: 0 }));
  const q = await buildQueue(body, { mint: PMC, priceUsd: 0.0001, decimals: 6, pools, poolAddresses: new Set(), user: null, userRaw: '1000000000', solUsd: 62, poolsOk: false, quote: async () => { throw new Error('timed out'); } });
  for (const sc of q.scenarios) { assert.equal(sc.you.unknown, true); assert.equal(sc.you.emptyAfter, false); assert.equal(sc.you.noMoney, false); }
});

test('priceAt picks the candle that holds the time, within an hour', () => {
  const s = [[100, 1], [160, 2], [220, 3]];
  assert.equal(priceAt(s, 170), 2);
  assert.equal(priceAt(s, 50), null);
  assert.equal(priceAt(s, 220 + 4000), null);
});

test('one SOL price for the page: CoinGecko when fresh, else the median of the SOL pools, never a stale one', async () => {
  const { pickSolUsd } = await import('../src/pools.mjs');
  const pools = qualifyingPools(fx('pools-multi-blep.json'), BLEP);
  const solPools = pools.filter(p => p.quoteSymbol === 'SOL' && p.quotePriceUsd > 0);
  assert.ok(solPools.length >= 1);
  assert.deepEqual(pickSolUsd({ usd: 62.44, at: 1, fresh: true }, pools), { usd: 62.44, source: 'coingecko' });
  const stale = pickSolUsd({ usd: 61.21, at: 1, fresh: false }, pools);
  assert.equal(stale.source, 'pools');
  assert.notEqual(stale.usd, 61.21);
  assert.deepEqual(pickSolUsd(null, []), { usd: null, source: null });
});
