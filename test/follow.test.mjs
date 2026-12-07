// follow(), the bot rule, trade sides and the crowd summary, on real CoinGecko trades recorded on 2026-12-07
// (test/fixtures/follow.json). Expected values were checked by hand against the raw trades.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { follow, isBotLike, isRouter, side, summarize, pickBuy, buyRow, groupBuys } from '../src/crowd.mjs';
import { sortTrades } from '../src/coingecko.mjs';

const F = JSON.parse(fs.readFileSync(new URL('./fixtures/follow.json', import.meta.url), 'utf8'));
const get = prefix => { const c = F.cases.find(x => x.name.startsWith(prefix)); assert.ok(c, prefix); return { ...c, trades: sortTrades(c.trades) }; };
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} vs ${b}`);
const BLEP = 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump';

test('FHpc: a trading bot (two full pages read, more left) is bot-like', () => {
  const c = get('FHpc');
  assert.ok(c.trades.length >= 600);
  assert.equal(isBotLike(c.trades, true, c.windowFrom), true);
  // even without the page cap flag, 60+ trades make it bot-like
  assert.equal(isBotLike(c.trades, false, c.windowFrom), true);
});

test('BrrrrPDA: a quick flip is sold_all and came out ahead', () => {
  const c = get('BrrrrPDA');
  const r = follow(c.trades, c.chainBalance, c.mint);
  assert.equal(r.fate, 'sold_all');
  assert.equal(r.exitSeenPartly, false);
  close(r.tokIn, 4529566.554177);
  close(r.tokOut, r.tokIn);
  assert.ok(r.usdOut > r.usdIn, 'came out ahead');
  close(r.usdIn, 36.5062, 1e-4);
  close(r.usdOut, 41.2896, 1e-4);
  assert.equal(new Date(r.endT * 1000).toISOString(), '2026-12-05T16:39:28.000Z');
  assert.equal(isBotLike(c.trades, false, c.windowFrom), false);
});

test('SADWY: chain balance 0 while its trades leave tokens follows the tokOut / tokIn rule', () => {
  const c = get('SADWY');
  assert.equal(c.chainBalance, 0);
  const r = follow(c.trades, c.chainBalance, c.mint);
  // the trades leave 20,128 tokens, but 92 percent of the bag was sold on record: counted as sold, seen partly
  assert.ok(r.tokOut / r.tokIn >= 0.5 && r.tokOut / r.tokIn < 0.98);
  assert.equal(r.endT, null);
  assert.equal(r.fate, 'sold_all');
  assert.equal(r.exitSeenPartly, true);
  assert.equal(r.left, 0);
  // the same trades with an unknown chain balance: tokens left on record, so sold_part
  assert.equal(follow(c.trades, null, c.mint).fate, 'sold_part');
  // and if less than half had been sold, it would be "moved"
  const firstSell = c.trades.findIndex(t => side(t, c.mint) === 'sell');
  const onlyBuys = c.trades.slice(0, firstSell);
  assert.equal(follow(onlyBuys, 0, c.mint).fate, 'moved');
});

test('GgbCF: its buys in the window were swaps routed through Pois (bought and sold in one transaction), so no bag', () => {
  const c = get('GgbCF');
  assert.ok(c.chainBalance > 30e6, 'still holds a big bag on chain today');
  // SOL to Pois to BR8Dz in each transaction: the Pois bought is sold on in the same transaction
  const r = follow(c.trades, c.chainBalance, c.mint, { buyUntil: c.windowFrom + 59 });
  assert.equal(r.fate, 'unknown');
  assert.equal(r.tokIn, 0);
  assert.ok(r.passThrough >= 4);
  assert.equal(isRouter(c.trades, c.mint, { from: c.windowFrom, until: c.windowFrom + 59 }), true);
  assert.equal(isBotLike(c.trades, false, c.windowFrom), true);
});

test('AfKY (Pois): an arbitrage that buys and sells in one transaction, both legs against SOL, is no bag and is a router', () => {
  // review case: every transaction is a buy on one pool and a sale on another; CoinGecko lists the sale first,
  // so before the fix the window buy stayed open for 11.8 days and the wallet "came out ahead" at 1.58x
  const POIS = 'CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump';
  const trades = JSON.parse(fs.readFileSync(new URL('./fixtures/arb-afky.json', import.meta.url), 'utf8'));
  const from = Date.UTC(2026, 10, 17, 4, 43) / 1000;
  const r = follow(trades, 0, POIS, { buyUntil: from + 59 });
  assert.notEqual(r.fate, 'sold_all');
  assert.equal(r.tokIn, 0);
  assert.equal(r.endT, null);
  assert.equal(isRouter(trades, POIS, { from, until: from + 59 }), true);
  assert.equal(isBotLike(trades, false, from), false, 'only the router rule catches it');
});

test('inside one transaction a buy comes before a sale; a real flip in one transaction still counts', () => {
  const POIS = 'CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump', SOL = 'So11111111111111111111111111111111111111112';
  const at = s => new Date(s * 1000).toISOString();
  const leg = (tx, s, sideOf, amt, usd) => ({ tx_hash: tx, block_number: s, block_timestamp: at(s), kind: 'buy', from_token_address: sideOf === 'buy' ? SOL : POIS, to_token_address: sideOf === 'buy' ? POIS : SOL, from_token_amount: String(sideOf === 'buy' ? 1 : amt), to_token_amount: String(sideOf === 'buy' ? amt : 1), volume_in_usd: String(usd) });
  // newest first as CoinGecko lists it: the sale of 40 before the buy of 100 in the same transaction
  const r = follow([leg('a', 10, 'sell', 40, 4), leg('a', 10, 'buy', 100, 10)], 60, POIS);
  assert.equal(r.tokIn, 100); assert.equal(r.tokOut, 40); assert.equal(r.fate, 'sold_part'); assert.equal(r.passThrough, 0);
  // the same amount in and out in one transaction is a pass through, not a bag
  const p = follow([leg('b', 10, 'sell', 100, 10), leg('b', 10, 'buy', 100, 10)], 0, POIS);
  assert.equal(p.tokIn, 0); assert.equal(p.passThrough, 1);
});

test('HeBPpgzm: a sale larger than the bag counts only the bag share of its USD', () => {
  const c = get('HeBPpgzm');
  const r = follow(c.trades, c.chainBalance, c.mint);
  // hand check: 3 buys 57,127.447405 + 55,068.876199 + 56,779.6278 = 168,975.951404 tokens for 4.84 + 4.91 + 4.89 USD;
  // the sale of 326,763.977518 for 21.18 USD counts 168,975.951404 / 326,763.977518 of its USD
  close(r.tokIn, 168975.951404);
  close(r.tokOut, 168975.951404);
  const sale = c.trades.find(t => side(t, c.mint) === 'sell');
  close(r.usdOut, +sale.volume_in_usd * (168975.951404 / +sale.from_token_amount));
  assert.equal(r.fate, 'sold_all');
  close((r.endT - c.windowFrom) / 60, 8.0333333, 1e-6);
});

test('a sale before the first buy (tokens from before the window) is ignored', () => {
  const c = get('sale before');
  assert.equal(side(c.trades[0], c.mint), 'sell');
  const r = follow(c.trades, c.chainBalance, c.mint);
  const firstBuy = c.trades.findIndex(t => side(t, c.mint) === 'buy');
  const soldBefore = c.trades.slice(0, firstBuy).reduce((a, t) => a + +t.from_token_amount, 0);
  assert.ok(soldBefore > 0);
  assert.ok(r.tokOut <= r.tokIn + 1e-9);
  assert.equal(r.firstBuyT, Date.parse(c.trades[firstBuy].block_timestamp) / 1000);
});

test('side() reads token addresses, not kind (a "buy" of X in an X / Blep pool is a sale of Blep)', () => {
  const t = { kind: 'buy', from_token_address: BLEP, to_token_address: 'Fl3pXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', from_token_amount: '10', to_token_amount: '1' };
  assert.equal(side(t, BLEP), 'sell');
  assert.equal(side({ ...t, from_token_address: 'a', to_token_address: 'b' }, BLEP), null);
});

test('synthetic edge cases: no buy, re-buy, dust left under 2 percent', () => {
  const T = (s, kind, amount, usd, mint = BLEP) => ({ block_number: s, block_timestamp: new Date(s * 1000).toISOString(), kind, from_token_address: kind === 'sell' ? mint : 'So11111111111111111111111111111111111111112', to_token_address: kind === 'buy' ? mint : 'So11111111111111111111111111111111111111112', from_token_amount: String(kind === 'sell' ? amount : 1), to_token_amount: String(kind === 'buy' ? amount : 1), volume_in_usd: String(usd) });
  assert.equal(follow([T(1, 'sell', 5, 5)], 0, BLEP).fate, 'unknown');
  const r = follow([T(1, 'buy', 100, 10), T(2, 'sell', 99, 20), T(3, 'buy', 50, 5)], 0, BLEP);
  assert.equal(r.fate, 'sold_all'); assert.equal(r.tokIn, 100); assert.equal(r.usdIn, 10); assert.equal(r.endT, 2);
  const h = follow([T(1, 'buy', 100, 10)], 100, BLEP);
  assert.equal(h.fate, 'holding'); assert.equal(h.left, 100);
  const p = follow([T(1, 'buy', 100, 10), T(2, 'sell', 40, 8)], 80, BLEP);
  assert.equal(p.fate, 'sold_part'); assert.equal(p.left, 60);
});

// Section: fixes from the review (2026-12-07)
const T = (s, kind, amount, usd, mint = BLEP) => ({ block_number: s, block_timestamp: new Date(s * 1000).toISOString(), kind, from_token_address: kind === 'sell' ? mint : 'So11111111111111111111111111111111111111112', to_token_address: kind === 'buy' ? mint : 'So11111111111111111111111111111111111111112', from_token_amount: String(kind === 'sell' ? amount : 1), to_token_amount: String(kind === 'buy' ? amount : 1), volume_in_usd: String(usd) });

test('the exit time is the sale that closed the bag, not a later dust sale', () => {
  // the PMC case from the review: two buys, two sells close the bag in the first minute, a dust sale hours later
  const t0 = Date.UTC(2026, 11, 6, 10, 34, 0) / 1000;
  const trades = [T(t0 + 5, 'buy', 1258.58, 600), T(t0 + 9, 'buy', 1797.01, 860), T(t0 + 19, 'sell', 2259.05, 1100), T(t0 + 35, 'sell', 1602.69, 780), T(t0 + 381 * 60, 'sell', 222, 0.01)];
  const r = follow(trades, 0, BLEP);
  assert.equal(r.fate, 'sold_all');
  assert.equal(r.endT, t0 + 35);
  // only the bag share of the closing sale counts, and the dust sale adds nothing
  close(r.tokOut, 1258.58 + 1797.01);
  close(r.usdOut, 1100 + 780 * ((1258.58 + 1797.01 - 2259.05) / 1602.69));
  // a later buy and a later full sale do not move it either
  const r2 = follow([...trades, T(t0 + 400 * 60, 'buy', 5000, 10), T(t0 + 401 * 60, 'sell', 5000, 3)], 0, BLEP);
  assert.equal(r2.endT, t0 + 35);
  close(r2.usdOut, r.usdOut);
});

test('trades in any order are followed oldest first (a buy in an older 30 day window, sold in a newer one)', () => {
  const buyT = Date.UTC(2026, 9, 9, 8, 30) / 1000, sellT = Date.UTC(2026, 10, 8, 8, 30) / 1000;
  // findBuys reads the newest window first, so before the fix the sale came before the buy
  const newestFirst = [T(sellT, 'sell', 1000, 200), T(buyT, 'buy', 1000, 100)];
  const r = follow(newestFirst, 0, BLEP);
  assert.equal(r.fate, 'sold_all');
  assert.equal(r.usdOut, 200);
  assert.equal(r.endT, sellT);
});

test('the bag is what was bought in the window: later buys are not added (buyUntil)', () => {
  // SADWY on Pois, real trades: bought 126,997.915708 at 04:43:57, sold 120,725.663547 at 04:44:01, bought again at
  // 04:45:37 (after the 04:43 window) and sold 115,133.827854 at 04:45:42, which closes the window bag
  const c = get('SADWY');
  const r = follow(c.trades, c.chainBalance, c.mint, { buyUntil: c.windowFrom + 59 });
  assert.equal(r.fate, 'sold_all');
  assert.equal(r.exitSeenPartly, false);
  close(r.tokIn, 126997.915708);
  assert.equal(new Date(r.endT * 1000).toISOString(), '2026-11-17T04:45:42.000Z');
  const second = c.trades.find(t => t.block_timestamp === '2026-11-17T04:45:42Z');
  const first = c.trades.find(t => t.block_timestamp === '2026-11-17T04:44:01Z');
  close(r.usdOut, +first.volume_in_usd + +second.volume_in_usd * ((126997.915708 - 120725.663547) / 115133.827854));
  // HeBPpgzm on Blep: only the buy at 17:09:01 is in the window; the 17:17:02 sale counts its share of that bag
  const h = get('HeBPpgzm');
  const rh = follow(h.trades, h.chainBalance, h.mint, { buyUntil: h.windowFrom + 59 });
  close(rh.tokIn, 57127.447405);
  close(rh.usdIn, 4.83561710220584);
  const sale = h.trades.find(t => side(t, h.mint) === 'sell');
  close(rh.usdOut, +sale.volume_in_usd * (57127.447405 / +sale.from_token_amount));
  assert.equal(rh.fate, 'sold_all');
  // synthetic: a buy after the window that is still held does not make the window bag "held"
  const s = follow([T(10, 'buy', 100, 10), T(100, 'buy', 900, 90), T(200, 'sell', 100, 12)], 900, BLEP, { buyUntil: 59 });
  assert.equal(s.fate, 'sold_all'); assert.equal(s.usdIn, 10); assert.equal(s.usdOut, 12); assert.equal(s.endT, 200);
});

test('summarize: medians (odd and even), bots left out, small crowd, partly seen sellers kept out of medians', () => {
  const w = (fate, extra = {}) => ({ fate, botLike: false, usdIn: 10, usdOut: 0, result: null, minutesToExit: null, ...extra });
  const list = [
    w('sold_all', { usdOut: 5, minutesToExit: 2, result: 0.5 }),
    w('sold_all', { usdOut: 20, minutesToExit: 10, result: 2 }),
    w('sold_all', { usdOut: 8, minutesToExit: 4, result: 0.8 }),
    w('sold_all', { usdOut: 1, minutesToExit: 1000, result: 0.1, botLike: true }),
    w('sold_all', { usdOut: 2, exitSeenPartly: true, result: 0.2 }),
    w('holding', { result: 1.5 }),
    w('moved'),
  ];
  const s = summarize(list, { crowdSize: 20 });
  assert.equal(s.size, 20); assert.equal(s.followed, 7); assert.equal(s.sampled, true);
  assert.equal(s.bots, 1); assert.equal(s.people, 6);
  // soldAll counts the 3 sellers whose whole exit we saw, the rule the crowd picture uses (review: the headline
  // said "all 13 sold" while the dots showed 12 sellers and 1 "moved or unclear"); the partly seen one is apart
  assert.equal(s.soldAll, 3); assert.equal(s.holding, 1); assert.equal(s.moved, 1);
  assert.equal(s.medianMinutesToExit, 4);
  assert.equal(s.medianExitMultiple, 0.8);
  // the medians use the 3 whose whole exit we saw
  assert.equal(s.medianSellers, 3);
  assert.equal(s.partlySeenSellers, 1);
  assert.equal(s.cameOutAhead, 2);
  assert.equal(s.smallCrowd, false);
  const even = summarize(list.slice(0, 2), { crowdSize: 2 });
  assert.equal(even.medianMinutesToExit, 6);
  assert.equal(even.medianExitMultiple, 1.25);
  assert.equal(even.smallCrowd, true);
  const withBots = summarize(list, { crowdSize: 20, includeBots: true });
  assert.equal(withBots.soldAll, 4);
  assert.equal(withBots.medianMinutesToExit, 7);
});

test('pickBuy: by transaction, by minute, else the largest buy', () => {
  const buys = [{ t: 1000, tx: 'a', usd: 5 }, { t: 1130, tx: 'b', usd: 50 }, { t: 1150, tx: 'c', usd: 20 }];
  assert.equal(pickBuy(buys).tx, 'b');
  assert.equal(pickBuy(buys, { buyTx: 'c' }).tx, 'c');
  assert.equal(pickBuy(buys, { buyTx: 'zz' }), null);
  assert.equal(pickBuy(buys, { minute: 1100 }).tx, 'b');
  assert.equal(pickBuy(buys, { minute: 1140 }).tx, 'c');
  assert.equal(pickBuy([], {}), null);
  const row = buyRow({ block_timestamp: '2026-12-05T17:09:37Z', tx_hash: 'x', to_token_address: BLEP, from_token_address: 'So11111111111111111111111111111111111111112', to_token_amount: '1609722.639243', volume_in_usd: '141.44', price_to_in_usd: '0.0000878' }, BLEP);
  assert.equal(row.t, Date.UTC(2026, 11, 5, 17, 9, 37) / 1000);
  assert.equal(row.tokens, 1609722.639243);
});

test('a wallet that routes a swap of another coin through the token in the window is a router, a plain flip is not', () => {
  // the Pois wallet BPaF9 from the review: SOL to Pois to BR8Dz in one transaction (bought BR8Dz through Pois),
  // then BR8Dz to Pois to SOL four seconds later; before, it "paid" twice and showed as a 0.52x loss
  const POIS = 'CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump', SOL = 'So11111111111111111111111111111111111111112', X = 'BR8DzXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';
  const from = Date.UTC(2026, 10, 17, 4, 43) / 1000, t0 = from + 53;
  const leg = (s, a, b, fa, ta, usd) => ({ block_number: s, block_timestamp: new Date(s * 1000).toISOString(), kind: 'buy', from_token_address: a, to_token_address: b, from_token_amount: String(fa), to_token_amount: String(ta), volume_in_usd: String(usd) });
  const trades = [leg(t0, SOL, POIS, 2.3, 1000, 144.75), leg(t0, POIS, X, 1000, 50, 142.23), leg(t0 + 4, X, POIS, 50, 1000, 159.67), leg(t0 + 4, POIS, SOL, 1000, 2.5, 157.25)];
  assert.equal(isRouter(trades, POIS, { from, until: from + 59 }), true);
  // a buy and a sale seconds apart, both against SOL, is a person flipping
  const flip = [leg(t0, SOL, POIS, 2.3, 1000, 144.75), leg(t0 + 3, POIS, SOL, 1000, 2.5, 157.25)];
  assert.equal(isRouter(flip, POIS, { from, until: from + 59 }), false);
  assert.equal(isBotLike(flip, false, from), false);
  // routing days after the window (dKMjeG on Pois) does not turn a real buyer into a router
  const later = [leg(t0, SOL, POIS, 2.3, 1000, 153.43), leg(t0 + 2, POIS, SOL, 1000, 2.5, 76.33), leg(t0 + 86400, POIS, X, 10, 1, 529.85), leg(t0 + 86400, SOL, POIS, 1, 10, 556.78)];
  assert.equal(isRouter(later, POIS, { from, until: from + 59 }), false);
});

test('buys are one per transaction: the pool legs of a routed swap are summed, so the largest is by transaction', () => {
  // review case (wallet 1jqBx on 2V1Vc): tx 3G8W was two legs, 80.97 USD on Meteora and 44.93 USD on Orca
  const rows = [
    { t: 100, tx: '3G8W', usd: 80.97, tokens: 800, priceUsd: 0.1012, pool: 'p1', dex: 'meteora' },
    { t: 100, tx: '3G8W', usd: 44.93, tokens: 450, priceUsd: 0.0998, pool: 'p2', dex: 'orca' },
    { t: 50, tx: '4RaV', usd: 92.96, tokens: 900, priceUsd: 0.1033, pool: 'p1', dex: 'meteora' },
    { t: 50, tx: '4RaV', usd: 31.71, tokens: 300, priceUsd: 0.1057, pool: 'p3', dex: 'raydium' },
    { t: 10, tx: 'solo', usd: 5, tokens: 50, priceUsd: 0.1, pool: 'p1', dex: 'meteora' },
  ];
  const g = groupBuys(rows);
  assert.equal(g.length, 3);
  assert.deepEqual(g.map(b => b.tx), ['3G8W', '4RaV', 'solo']);
  close(g[0].usd, 125.9); close(g[0].tokens, 1250); close(g[0].priceUsd, 125.9 / 1250);
  assert.equal(g[0].legs, 2); assert.equal(g[0].dex, 'meteora'); assert.deepEqual(g[0].dexes, ['meteora', 'orca']);
  assert.equal(g[2].legs, 1); assert.equal(g[2].priceUsd, 0.1);
  assert.equal(pickBuy(g).tx, '3G8W');
});
