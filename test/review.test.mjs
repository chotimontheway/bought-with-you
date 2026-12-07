// Fixes from the third review: the visitor address behind a proxy, the bounded quote cache, CoinGecko's
// "Invalid token" answered like a 404, the examples read once, and results of a window that had not ended.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-review-'));
const exDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-review-ex-'));
process.env.BWY_NO_DOTENV = '1';
process.env.BWY_DATA_DIR = dataDir;
process.env.BWY_EXAMPLES_DIR = exDir;
process.env.COINGECKO_API_KEY = 'test-key-not-real';
process.env.JUP_RPS = '5000';
process.env.QUOTE_CACHE_MAX = '40';
delete process.env.BWY_FIXTURES; delete process.env.CG_FIXTURES;
const realFetch = globalThis.fetch;
let fetches = [];
let answer = () => ({ status: 200, body: {} });
globalThis.fetch = async url => { fetches.push(String(url)); const a = answer(String(url)); return { status: a.status, json: async () => a.body }; };

const { clientIpOf } = await import('../src/server.mjs');
const { rawQuote, quoteCacheSize, QUOTE_CACHE_MAX } = await import('../src/jupiter.mjs');
const { walletTrades, CgError } = await import('../src/coingecko.mjs');
const { loadExamples, storedResult, saveResult } = await import('../src/jobs.mjs');
const { RESULT_VERSION } = await import('../src/analyze.mjs');
const { flushUsage } = await import('../src/util.mjs');

test.after(() => { flushUsage(); globalThis.fetch = realFetch; for (const d of [dataDir, exDir]) fs.rmSync(d, { recursive: true, force: true }); });

test('behind a proxy the visitor is the right-most x-forwarded-for entry, which the client cannot forge', () => {
  // nginx $proxy_add_x_forwarded_for keeps what the client sent and appends the address it saw
  assert.equal(clientIpOf('6.6.6.6, 203.0.113.9', '127.0.0.1', { trust: true, hops: 1 }), '203.0.113.9');
  assert.equal(clientIpOf('203.0.113.9', '127.0.0.1', { trust: true, hops: 1 }), '203.0.113.9');
  // two proxies in a row
  assert.equal(clientIpOf('6.6.6.6, 203.0.113.9, 10.0.0.2', '127.0.0.1', { trust: true, hops: 2 }), '203.0.113.9');
  // not trusted: the socket address, whatever the header says
  assert.equal(clientIpOf('6.6.6.6', '198.51.100.1', { trust: false, hops: 1 }), '198.51.100.1');
  assert.equal(clientIpOf('', '198.51.100.1', { trust: true, hops: 1 }), '198.51.100.1');
});

test('the Jupiter quote cache stays bounded', async () => {
  answer = () => ({ status: 200, body: { outAmount: '1000', otherAmountThreshold: '990', routePlan: [] } });
  const mint = 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump';
  for (let i = 1; i <= QUOTE_CACHE_MAX + 50; i++) await rawQuote(mint, String(i));
  assert.ok(quoteCacheSize() <= QUOTE_CACHE_MAX, String(quoteCacheSize()));
});

test('CoinGecko "Invalid token" (a wallet pasted as a token) is answered like a 404 and remembered', async () => {
  fetches = [];
  answer = () => ({ status: 400, body: { error: 'Invalid token: C8Han9VnbNGdx5sLeJKecsq44Be6juDcFUwWXoNpuYhU' } });
  const w = 'J3ud5kYvukQw58htvCPr7Mg3Y4jQ3gNUqiLpxDjZP3ZK', notMint = 'C8Han9VnbNGdx5sLeJKecsq44Be6juDcFUwWXoNpuYhU';
  const now = Math.floor(Date.now() / 1000);
  await assert.rejects(walletTrades(w, notMint, now - 86400, now - 120, { now }), e => e instanceof CgError && e.status === 404);
  const n = fetches.length;
  await assert.rejects(walletTrades(w, notMint, now - 86400, now - 120, { now }), e => e instanceof CgError && e.status === 404);
  assert.equal(fetches.length, n, 'the second ask costs no call');
});

test('the examples are read once and again only when a file changes', async () => {
  const ex = { card: { order: 1 }, result: { id: 'a'.repeat(20), v: 1, asOf: 1 } };
  fs.writeFileSync(path.join(exDir, 'one.json'), JSON.stringify(ex));
  const a = loadExamples();
  assert.equal(a.length, 1);
  assert.equal(loadExamples(), a, 'the same list object, not parsed again');
});

test('a result whose window had not ended is not served as complete after a minute', () => {
  const now = Math.floor(Date.now() / 1000);
  const open = { id: 'b'.repeat(20), v: RESULT_VERSION, asOf: now - 300, window: { from: now - 400, to: now - 301, seconds: 900, open: true, end: now + 100 } };
  saveResult(open);
  assert.equal(storedResult(open.id, now), null);
  assert.ok(storedResult(open.id, now - 270), 'within its first minute it still opens');
  const done = { ...open, id: 'c'.repeat(20), window: { from: now - 1000, to: now - 101, seconds: 900 } };
  saveResult(done);
  assert.ok(storedResult(done.id, now));
});
