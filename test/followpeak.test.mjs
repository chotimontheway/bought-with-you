// Two paths no stored result had run before the fifth review, on recorded style answers (no network):
// following a wallet whose buy is older than one 30 day window (several forward windows, then the last minutes
// when the chain balance says a sale is missing), and "Who bought the top" paging back through hour candles to
// the peak hour, then its minutes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-followpeak-'));
const file = path.join(dir, 'rec.json');
process.env.BWY_DATA_DIR = dir;
process.env.BWY_FIXTURES = file;
process.env.BWY_NO_DOTENV = '1';
process.env.COINGECKO_API_KEY = '';
let fetched = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { fetched++; throw new Error('no network in this test'); };

const W = 'C8Han9VnbNGdx5sLeJKecsq44Be6juDcFUwWXoNpuYhU';
const MINT = 'CM65K38bqGePYkNQBjGRRDYMhyxgh9xTQg2HPQTFpump';
const SOL = 'So11111111111111111111111111111111111111112';
const { forwardWindows, isoMinute, nowTo, minuteOf } = await import('../src/util.mjs');
const { MAX_AGE } = await import('../src/analyze.mjs');

const now = Date.UTC(2026, 11, 7, 12, 3, 30) / 1000;
const minute = Date.UTC(2026, 8, 28, 4, 43) / 1000; // 70 days before
const trade = (t, kind, amount, usd, block) => ({ type: 'trade', attributes: {
  block_number: block, block_timestamp: new Date(t * 1000).toISOString().replace('.000Z', 'Z'), tx_hash: kind + t, tx_from_address: W, kind,
  from_token_address: kind === 'sell' ? MINT : SOL, to_token_address: kind === 'buy' ? MINT : SOL,
  from_token_amount: String(kind === 'sell' ? amount : 1), to_token_amount: String(kind === 'buy' ? amount : 1),
  volume_in_usd: String(usd), price_to_in_usd: '0.1', price_from_in_usd: '0.2', pool_address: 'P', pool_dex: 'pumpswap' } });
const tradesPath = (from, to) => `/onchain/networks/solana/wallets/${W}/trades?token=${MINT}&from=${isoMinute(from)}&to=${isoMinute(to)}&per_page=300&include_anomalous=true`;

// a crowd wallet of a buy older than a day reads up to a 10 minute boundary: 3 windows of 30 days for 70 days
const wins = forwardWindows(minute, Math.floor(now / 600) * 600, 6);
const cg = {};
cg[tradesPath(wins[0].from, wins[0].to)] = { data: [trade(minute + 20, 'sell', 100, 12, 120), trade(minute + 10, 'buy', 1000, 100, 100)], meta: {} };
cg[tradesPath(wins[1].from, wins[1].to)] = { data: [], meta: {} };
cg[tradesPath(wins[2].from, wins[2].to)] = { data: [], meta: {} };
// the sale in the last minutes, past the 10 minute boundary
const lateSell = nowTo(now) - 120;
cg[tradesPath(wins[2].to, nowTo(now))] = { data: [trade(lateSell, 'sell', 500, 40, 9000)], meta: {} };

// hour candles: a full page of 1000 ending at the newest hour, then a part page that starts the history
const PEAK_HOUR = minuteOf(now) - 3600 * 1100;
const hourT = i => Math.floor((minuteOf(now) - 3600) / 3600) * 3600 - i * 3600;
const candle = (t, hi, v = 50) => [t, hi * 0.9, hi, hi * 0.8, hi * 0.95, v];
const page1 = Array.from({ length: 1000 }, (_, i) => candle(hourT(i), 1 + (i % 7) * 0.01));
const first1 = hourT(999);
const page2 = Array.from({ length: 150 }, (_, i) => { const t = first1 - (i + 1) * 3600; return candle(t, t === Math.floor(PEAK_HOUR / 3600) * 3600 ? 9 : 2); });
const peakHour = Math.floor(PEAK_HOUR / 3600) * 3600;
const ohlcv = (tf, before, limit = 1000) => `/onchain/networks/solana/tokens/${MINT}/ohlcv/${tf}?aggregate=1&limit=${limit}${before ? `&before_timestamp=${before}` : ''}&include_empty_intervals=true`;
cg[`/onchain/networks/solana/tokens/${MINT}?include=top_pools`] = { data: { attributes: { symbol: 'Pois', name: 'Pois', image_url: 'missing.png', price_usd: '0.9' } } };
cg[ohlcv('hour', null)] = { data: { attributes: { ohlcv_list: page1 } } };
cg[ohlcv('hour', first1)] = { data: { attributes: { ohlcv_list: page2 } } };
// the minutes of the peak hour: the highest at minute 17, tied later at minute 40 (the first one wins)
cg[ohlcv('minute', peakHour + 3600, 60)] = { data: { attributes: { ohlcv_list: Array.from({ length: 60 }, (_, i) => candle(peakHour + i * 60, i === 17 || i === 40 ? 9 : 5, i === 50 ? 0 : 3)) } } };
fs.writeFileSync(file, JSON.stringify({ meta: {}, cg, rpc: {}, jup: {} }));

const { followWallet } = await import('../src/crowd.mjs');
const { peakMinute } = await import('../src/moments.mjs');
test.after(() => { globalThis.fetch = realFetch; fs.rmSync(dir, { recursive: true, force: true }); });

test('a buy 70 days old is followed through three 30 day windows, then the last minutes when the balance says a sale is missing', async () => {
  assert.equal(wins.length, 3);
  const f = await followWallet(W, MINT, minute, { chainBalance: 400, now, buyUntil: minute + 59 });
  assert.equal(f.windowsRead, 4, 'three windows and the read of the last minutes');
  assert.equal(f.fate, 'sold_part');
  assert.equal(f.tokIn, 1000);
  assert.equal(f.tokOut, 600);
  assert.equal(f.left, 400);
  close(f.usdOut, 52);
  assert.equal(fetched, 0);
});

test('a wallet whose balance matches what its trades leave reads only the windows', async () => {
  const f = await followWallet(W, MINT, minute, { chainBalance: 900, now, buyUntil: minute + 59 });
  assert.equal(f.windowsRead, 3);
  assert.equal(f.fate, 'sold_part');
  assert.equal(f.left, 900);
});

test('who bought the top: hour pages back to the start of the history, the peak hour, then its first highest minute', async () => {
  const out = await peakMinute(MINT, { now });
  assert.equal(out.peak.minute, peakHour + 17 * 60);
  assert.equal(out.peak.high, 9);
  close(out.peak.multipleNow, 0.9 / (9 * 0.95));
  assert.equal(out.searchedHours, 1150);
  assert.equal(out.wholeHistory, true, 'the second page was not full: the search saw the whole history');
  assert.ok(out.firstTradeHour <= page2[page2.length - 1][0]);
  assert.ok(peakHour >= now - MAX_AGE, 'inside the 180 days a crowd can be read');
  assert.equal(fetched, 0);
});

function close(a, b, tol = 1e-9) { assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} vs ${b}`); }
