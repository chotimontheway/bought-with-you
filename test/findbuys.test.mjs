// findBuys across 30 day windows: a buy in an older window, sold in a newer one. The windows are
// read newest first, but the trades must come back oldest first so follow() sees the buy before the sale.
// Runs on a small recording made here (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-findbuys-'));
const W = 'J3ud5kYvukQw58htvCPr7Mg3Y4jQ3gNUqiLpxDjZP3ZK';
const MINT = 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump';
const SOL = 'So11111111111111111111111111111111111111112';
const now = Date.UTC(2026, 11, 7, 9, 40) / 1000;
const buyT = now - 45 * 86400, sellT = now - 5 * 86400;
const trade = (t, kind, amount, usd, block) => ({ type: 'trade', attributes: {
  block_number: block, block_timestamp: new Date(t * 1000).toISOString().replace('.000Z', 'Z'), tx_hash: kind + t, tx_from_address: W, kind,
  from_token_address: kind === 'sell' ? MINT : SOL, to_token_address: kind === 'buy' ? MINT : SOL,
  from_token_amount: String(kind === 'sell' ? amount : 1), to_token_amount: String(kind === 'buy' ? amount : 1),
  volume_in_usd: String(usd), price_to_in_usd: '0.1', price_from_in_usd: '0.2', pool_address: 'P', pool_dex: 'pumpswap' } });

// replay only, no key, and any network use fails the test (config is read once, at the first import)
const file = path.join(dir, 'rec.json');
process.env.BWY_DATA_DIR = dir;
process.env.BWY_FIXTURES = file;
process.env.BWY_NO_DOTENV = '1';
process.env.COINGECKO_API_KEY = '';
let fetched = 0;
globalThis.fetch = async () => { fetched++; throw new Error('no network in this test'); };
const { backWindows, isoMinute } = await import('../src/util.mjs');
const wins = backWindows(now);
const pathOf = w => `/onchain/networks/solana/wallets/${W}/trades?token=${MINT}&from=${isoMinute(w.from)}&to=${isoMinute(w.to)}&per_page=300&include_anomalous=true`;
const inWin = (w, t) => t >= w.from && t < w.to;
const cg = {};
for (const w of wins) {
  // newest first, as CoinGecko answers
  const data = [inWin(w, sellT) ? trade(sellT, 'sell', 1000, 200, 900) : null, inWin(w, buyT) ? trade(buyT, 'buy', 1000, 100, 100) : null].filter(Boolean);
  cg[pathOf(w)] = { data, meta: {} };
}
assert.ok(!wins.some(w => inWin(w, buyT) && inWin(w, sellT)), 'the buy and the sale sit in different windows');
fs.writeFileSync(file, JSON.stringify({ meta: {}, cg, rpc: {}, jup: {} }));

const { findBuys, follow } = await import('../src/crowd.mjs');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('a buy older than 30 days, sold in a newer window: trades oldest first, fate sold_all', async () => {
  const fb = await findBuys(W, MINT, { expected: 1, now });
  assert.equal(fb.buys.length, 1);
  assert.equal(fb.scanned.length, 3, 'stops at the window that holds the expected buy');
  assert.equal(fetched, 0);
  assert.deepEqual(fb.trades.map(t => t.kind), ['buy', 'sell']);
  const f = follow(fb.trades, 0, MINT);
  assert.equal(f.fate, 'sold_all');
  assert.equal(f.usdOut, 200);
  assert.equal(f.endT, sellT);
});
