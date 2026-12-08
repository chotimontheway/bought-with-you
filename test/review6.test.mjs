// Fixes from the sixth review: two sellers are named instead of a median, small exit multiples keep their
// digits, a dust balance never gets an exit queue of its own, a sale that mixes the bag with other tokens is
// marked, request fields of the wrong type are a clean 400, the "no buy found" answer names the span searched,
// a rolling 30 day window for a token missing from the PnL list, and a per analysis call ceiling.
// Runs on a small recording made here (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-review6-'));
const W = 'J3ud5kYvukQw58htvCPr7Mg3Y4jQ3gNUqiLpxDjZP3ZK';
const MINT = 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump';
const SOL = 'So11111111111111111111111111111111111111112';
const now = Date.UTC(2026, 11, 7, 9, 40) / 1000;
const trade = (t, kind, amount, usd, tx = kind + t) => ({ type: 'trade', attributes: {
  block_number: t, block_timestamp: new Date(t * 1000).toISOString().replace('.000Z', 'Z'), tx_hash: tx, tx_from_address: W, kind,
  from_token_address: kind === 'sell' ? MINT : SOL, to_token_address: kind === 'buy' ? MINT : SOL,
  from_token_amount: String(kind === 'sell' ? amount : 1), to_token_amount: String(kind === 'buy' ? amount : 1),
  volume_in_usd: String(usd), price_to_in_usd: '0.1', price_from_in_usd: '0.2', pool_address: 'P', pool_dex: 'pumpswap' } });

const file = path.join(dir, 'rec.json');
process.env.BWY_DATA_DIR = dir;
process.env.BWY_FIXTURES = file;
process.env.BWY_NO_DOTENV = '1';
process.env.COINGECKO_API_KEY = '';
let fetched = 0;
globalThis.fetch = async () => { fetched++; throw new Error('no network in this test'); };
const { forwardWindows, isoMinute, nowTo } = await import('../src/util.mjs');

// a crowd wallet that bought 100 days ago and still holds: one window read, then the call ceiling says stop
const buyT = now - 100 * 86400;
const windowFrom = Math.floor(buyT / 60) * 60;
const wins = forwardWindows(windowFrom, Math.floor(now / 600) * 600, 6);
const pathOf = (w, from, to) => `/onchain/networks/solana/wallets/${w}/trades?token=${MINT}&from=${isoMinute(from)}&to=${isoMinute(to)}&per_page=300&include_anomalous=true`;
const cg = { [pathOf(W, wins[0].from, wins[0].to)]: { data: [trade(buyT + 5, 'buy', 1000, 100)], meta: {} } };
fs.writeFileSync(file, JSON.stringify({ meta: {}, cg, rpc: {}, jup: {} }));

const { followWallet, follow, summarize } = await import('../src/crowd.mjs');
const { headline, fmtMultiple, twoSellersWords } = await import('../src/headline.mjs');
const { normalizeInput, queueBag, AppError } = await import('../src/analyze.mjs');
const { noBuysMessage, rollingWindow } = await import('../src/server.mjs');
const ui = await import('../public/ui.js');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the call ceiling stops a crowd wallet after its first window: unknown and cut, never a made up fate', async () => {
  assert.ok(wins.length >= 4, 'a 100 day old buy spans several windows');
  let asked = 0;
  const f = await followWallet(W, MINT, windowFrom, { chainBalance: 1000, now, buyUntil: windowFrom + 59, canRead: () => { asked++; return false; } });
  assert.equal(f.fate, 'unknown'); assert.equal(f.cut, true); assert.equal(f.windowsRead, 1);
  assert.equal(asked, 1);
  assert.equal(fetched, 0);
});

test('two sellers are named one by one, never as a median that describes neither', () => {
  const w = (m, out) => ({ fate: 'sold_all', usdIn: 100, usdOut: out, minutesToExit: m, botLike: false });
  const c = summarize([w(384.4, 0.31), w(20, 115.7)]);
  assert.deepEqual(c.sellerResults.map(x => x.minutes), [20, 384.4]);
  assert.equal(twoSellersWords(c.sellerResults), 'one sold after 20 minutes at 1.16x, the other after 6 hours at 0.0031x');
  const r = { token: { symbol: 'PMC' }, crowd: { ...c, size: 16, followed: 2, capped: false }, buy: { t: now - 86400, minutesAfterLaunch: null }, window: { seconds: 60 }, wallet: W, you: null };
  const s = headline(r).sentence;
  // both people sold, each seen whole: one sentence names both (review 8: no "both have sold everything. Of the 2 sellers")
  assert.match(s, /We followed 2 of them\. Both sold everything: one after 20 minutes at 1\.16x, the other after 6 hours at 0\.0031x\./);
  assert.doesNotMatch(s, /Of the 2 sellers/);
  assert.doesNotMatch(s, /median/);
  // three sellers keep the median
  assert.equal(summarize([w(1, 50), w(2, 60), w(3, 70)]).sellerResults, null);
});

test('small exit multiples keep their digits, on the server and on the page', () => {
  for (const f of [fmtMultiple, ui.fmtMultiple]) {
    assert.equal(f(0.0031071902196141044), '0.0031x');
    assert.equal(f(0.58), '0.58x');
    assert.equal(f(0), '0.00x');
    assert.equal(f(0.00002), 'under 0.0001x');
    assert.equal(f(12.34), '12.3x');
  }
});

test('a sold bag that left dust gets the line as if kept, not a line for the dust', () => {
  const sold = { fate: 'sold_all', tokIn: 38000, balance: 0.008608, balanceRaw: '8608' };
  const q = queueBag(sold, 0.0024, 6);
  assert.equal(q.hypothetical, true); assert.equal(q.otherBuys, false);
  assert.equal(q.userRaw, '38000000000');
  // tokens from other buys worth something stay in the line, said as other buys
  const kept = queueBag({ ...sold, balance: 5000, balanceRaw: '5000000000' }, 0.0024, 6);
  assert.equal(kept.userRaw, '5000000000'); assert.equal(kept.otherBuys, true); assert.equal(kept.hypothetical, false);
  // the top holder whose buy passed through (no bag at all) keeps what it holds now
  const through = queueBag({ fate: 'unknown', tokIn: 0, balance: 33808277, balanceRaw: '33808277000000' }, 0.0024, 6);
  assert.equal(through.userRaw, '33808277000000'); assert.equal(through.otherBuys, true);
  // a holding wallet is untouched
  assert.equal(queueBag({ fate: 'holding', tokIn: 100, balance: 100, balanceRaw: '100000000' }, 1, 6).userRaw, '100000000');
});

test('a sale that also takes tokens from outside the bag (older buys or a buy again) is marked mixed', () => {
  const t0 = now - 3 * 86400;
  const bag = [trade(t0, 'buy', 223882, 48.63), trade(t0 + 3600, 'buy', 541560, 90), trade(t0 + 7200, 'sell', 609347, 98.33)];
  const f = follow(bag.map(x => x.attributes), 0, MINT, { buyUntil: t0 + 59 });
  assert.equal(f.fate, 'sold_all'); assert.equal(f.mixedSales, true);
  const clean = follow([trade(t0, 'buy', 1000, 10), trade(t0 + 60, 'sell', 1000, 12)].map(x => x.attributes), 0, MINT, { buyUntil: t0 + 59 });
  assert.equal(clean.mixedSales, false);
  const r = { token: { symbol: 'Pois' }, crowd: { size: 0, followed: 0 }, buy: { t: t0, minutesAfterLaunch: null }, window: { seconds: 60 }, wallet: W,
    you: { fate: 'sold_all', usdIn: 48.63, usdOut: 36.13, minutesToExit: 1527.4, mixedSales: true } };
  assert.match(headline(r).sentence, /You paid 48\.63 USD and, by our count, already sold this bag for about 36\.13 USD, after 25 hours\./);
});

test('request fields of the wrong type are a clean 400 (bad_input), never a crash', () => {
  for (const body of [{ mint: { toString: 1 } }, { mint: MINT, wallet: ['x'] }, { mint: MINT, buyTx: 5 }, { mint: MINT, minute: { a: 1 } }, { mint: MINT, window: [60] }, { mint: MINT, minute: '12abc' }]) {
    assert.throws(() => normalizeInput(body, 60), e => e instanceof AppError && e.code === 'bad_input' && e.status === 400, JSON.stringify(body));
  }
  const ok = normalizeInput({ wallet: W, mint: MINT, minute: '1796553240', window: '300' }, 60);
  assert.equal(ok.minute, 1796553240); assert.equal(ok.window, 300);
});

test('"no buy found" names the span really searched, and a rolling 30 day window ends now', () => {
  const rw = rollingWindow(now);
  assert.equal(rw.to, nowTo(now));
  assert.ok(rw.to - rw.from <= 30 * 86400 && rw.to - rw.from > 30 * 86400 - 60);
  assert.equal(rw.from % 60, 0);
  assert.match(noBuysMessage(rw.from, now, { pnlListed: false }), /in the last 30 days\. CoinGecko's profit and loss list for this wallet does not include it either\./);
  assert.match(noBuysMessage(now - 200 * 86400, now), /in the last 180 days\. If you bought/);
});
