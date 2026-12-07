// A buy from a few minutes ago: it can be found and followed (the newest window ends at the start of the previous
// minute, not at a 10 minute floor), and the wallet lookup reads a capped number of pages. Replay only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-recent-'));
const W = 'J3ud5kYvukQw58htvCPr7Mg3Y4jQ3gNUqiLpxDjZP3ZK';
const MINT = 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump';
const SOL = 'So11111111111111111111111111111111111111112';
const now = Date.UTC(2026, 11, 7, 9, 40, 30) / 1000;
const minute = Date.UTC(2026, 11, 7, 9, 35) / 1000;
const buyT = minute + 10, sellT = minute + 140;
const trade = (t, kind, amount, usd, block) => ({ type: 'trade', attributes: {
  block_number: block, block_timestamp: new Date(t * 1000).toISOString().replace('.000Z', 'Z'), tx_hash: kind + t, tx_from_address: W, kind,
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
const { forwardWindows, backWindows, isoMinute, nowTo } = await import('../src/util.mjs');
const pathOf = (w, cursor) => `/onchain/networks/solana/wallets/${W}/trades?token=${MINT}&from=${isoMinute(w.from)}&to=${isoMinute(w.to)}&per_page=300&include_anomalous=true${cursor ? `&cursor=${cursor}` : ''}`;
const fwd = forwardWindows(minute, now);
const back = backWindows(now);
const cg = {};
// newest first, as CoinGecko answers
cg[pathOf(fwd[0])] = { data: [trade(sellT, 'sell', 1000, 80, 900), trade(buyT, 'buy', 1000, 100, 100)], meta: {} };
cg[pathOf(back[0])] = { data: [trade(sellT, 'sell', 1000, 80, 900), trade(buyT, 'buy', 1000, 100, 100)], meta: { next_cursor: 'c2' } };
cg[pathOf(back[0], 'c2')] = { data: [], meta: {} };
fs.writeFileSync(file, JSON.stringify({ meta: {}, cg, rpc: {}, jup: {} }));

const { followWallet, findBuys } = await import('../src/crowd.mjs');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a buy 5 minutes ago gets a follow window that reaches the previous minute', () => {
  assert.equal(fwd.length, 1);
  assert.equal(fwd[0].from, minute);
  assert.equal(fwd[0].to, nowTo(now));
  assert.ok(fwd[0].to > sellT, 'the sale 2 minutes after the buy is inside the window');
  assert.ok(back[0].to >= sellT, 'the newest lookup window reaches the buy too');
  // a buy in the minute that just ended still gets that minute
  const last = forwardWindows(nowTo(now), now);
  assert.equal(last.length, 1);
  assert.equal(last[0].to - last[0].from, 60);
  assert.ok(last[0].to <= now);
});

test('a buy 5 minutes ago, sold 2 minutes later, is followed to the sale', async () => {
  const f = await followWallet(W, MINT, minute, { chainBalance: 0, now, buyUntil: minute + 59 });
  assert.equal(f.fate, 'sold_all');
  assert.equal(f.windowsRead, 1);
  assert.equal(f.usdIn, 100);
  assert.equal(f.usdOut, 80);
  assert.equal(f.endT, sellT);
  assert.equal(fetched, 0);
});

test('the buy lookup reads at most maxPagesTotal pages', async () => {
  const fb = await findBuys(W, MINT, { expected: 5, now, maxPagesTotal: 1 });
  assert.equal(fb.buys.length, 1);
  assert.equal(fb.scanned.length, 1);
  assert.equal(fb.capped, true);
  assert.equal(fetched, 0);
});
