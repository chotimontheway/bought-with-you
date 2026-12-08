// Fixes from the seventh review: a held thin token stays under "You hold", visitors on IPv6 count by their /64,
// the budget counters stay private behind a proxy, raw amounts fit in a u64, cached lookups are not charged as
// lookups, unknown page paths answer 404, CoinGecko's "busy" goes to the analysis that waits, and percentages
// just under 100 never round up. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-review7-'));
process.env.BWY_DATA_DIR = dir;
process.env.BWY_NO_DOTENV = '1';
process.env.COINGECKO_API_KEY = 'test-key-not-real';
delete process.env.BWY_FIXTURES; delete process.env.CG_FIXTURES;
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('no network in this test'); };

const { pickerLists, rateKeyOf, rawAmount, U64_MAX, healthDetailsFor, isLocalOrigin, cachedLookup, keepLookup, spaRoute } = await import('../src/server.mjs');
const { rawQuote } = await import('../src/jupiter.mjs');
const { cg, cgEvents, usageScope } = await import('../src/coingecko.mjs');
const { flushUsage } = await import('../src/util.mjs');
const { fmtPct } = await import('../public/ui.js');

test.after(() => { flushUsage(); globalThis.fetch = realFetch; fs.rmSync(dir, { recursive: true, force: true }); });

const PMC = 'GviMXQYgpdkTZJix1WDUxyhx8z8BoTMGfwWMis27pump';
const QAURA = 'QAURAk1Ypa9r3a4T3jrqk4SXS5vJxAv5d3yRo6Bdk7G';
const SPAM = 'Spam111111111111111111111111111111111111111';
const GONE = 'Gone111111111111111111111111111111111111111';

test('token picker (review case, demo 3): a held token with thin pools stays under "You hold", marked thin, never under "bought before"', () => {
  const bal = { data: { attributes: { balances: [
    { token_type: 'spl', address: QAURA, symbol: 'QAURA', name: 'Q', decimals: 6, balance: '10', value_usd: '50', price_usd: '5', total_reserve_in_usd: '250000' },
    // the review's numbers: 4,759,067.461846 PMC worth 6.437 USD, pools with 954.828 USD in all
    { token_type: 'spl', address: PMC, symbol: 'PMC', name: 'PMC', decimals: 6, balance: '4759067.461846', value_usd: '6.437', price_usd: '0.00000135', total_reserve_in_usd: '954.828' },
    // a thin token the wallet never bought: an airdrop, left out
    { token_type: 'spl', address: SPAM, symbol: 'FREE', name: 'Free', decimals: 6, balance: '1000', value_usd: '0.01', total_reserve_in_usd: '12' },
  ] } } };
  const pnl = { data: { attributes: { token_stats: [
    { address: PMC, symbol: 'PMC', name: 'PMC', total_buy_count: 1, total_sell_count: 0, total_buy_usd: '2388.97' },
    { address: GONE, symbol: 'GONE', name: 'Gone', total_buy_count: 2, total_sell_count: 2, total_buy_usd: '40' },
    // a row whose address is not a Solana address is never sent on (it would go into a request path and a link)
    { address: 'not/an-address?x=1', symbol: 'BAD', total_buy_count: 3, total_buy_usd: '99999' },
  ] } } };
  const { held, bought } = pickerLists(bal, pnl);
  assert.deepEqual(held.map(t => t.address), [QAURA, PMC]);
  const pmc = held.find(t => t.address === PMC);
  assert.equal(pmc.thin, true); assert.equal(pmc.balance, 4759067.461846); assert.equal(pmc.buyCount, 1);
  assert.equal(held.find(t => t.address === QAURA).thin, undefined);
  assert.deepEqual(bought.map(t => t.address), [GONE]);
});

test('rate limit keys: IPv6 addresses count by their /64, IPv4 as it is', () => {
  assert.equal(rateKeyOf('2001:db8:1:2::5'), rateKeyOf('2001:db8:1:2:ffff:ffff:ffff:1'));
  assert.equal(rateKeyOf('2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(rateKeyOf('[2001:db8:1:2::9]'), '2001:db8:1:2::/64');
  assert.notEqual(rateKeyOf('2001:db8:1:2::5'), rateKeyOf('2001:db8:1:3::5'));
  assert.equal(rateKeyOf('203.0.113.9'), '203.0.113.9');
  assert.equal(rateKeyOf('::ffff:203.0.113.9'), '203.0.113.9');
  assert.notEqual(rateKeyOf('203.0.113.9'), rateKeyOf('203.0.113.10'));
});

test('health counters: only for this machine, and by default only while PUBLIC_ORIGIN is local', () => {
  assert.equal(isLocalOrigin('http://localhost:8821'), true);
  assert.equal(isLocalOrigin('http://127.0.0.1:9000'), true);
  assert.equal(isLocalOrigin('https://boughtwithyou.example'), false);
  // a proxy on the same host with TRUST_PROXY forgotten: every visitor comes from 127.0.0.1
  assert.equal(healthDetailsFor('127.0.0.1', { trust: false, flag: null, origin: 'https://boughtwithyou.example' }), false);
  assert.equal(healthDetailsFor('127.0.0.1', { trust: false, flag: null, origin: 'http://localhost:8821' }), true);
  assert.equal(healthDetailsFor('127.0.0.1', { trust: false, flag: true, origin: 'https://boughtwithyou.example' }), true);
  assert.equal(healthDetailsFor('127.0.0.1', { trust: false, flag: false, origin: 'http://localhost:8821' }), false);
  assert.equal(healthDetailsFor('203.0.113.9', { trust: false, flag: true, origin: 'http://localhost:8821' }), false);
  assert.equal(healthDetailsFor('127.0.0.1', { trust: true, flag: true, origin: 'http://localhost:8821' }), false);
});

test('raw amounts must fit in a u64; Jupiter is never asked for a bigger one', async () => {
  assert.equal(rawAmount('18446744073709551615'), '18446744073709551615');
  assert.equal(rawAmount('18446744073709551616'), null);
  assert.equal(rawAmount('999999999999999999999999999999'), null);
  assert.equal(rawAmount('0'), null);
  assert.equal(U64_MAX, 2n ** 64n - 1n);
  let asked = 0;
  globalThis.fetch = async () => { asked++; throw new Error('no network'); };
  await assert.rejects(rawQuote(PMC, String(U64_MAX + 1n)), e => e.badRequest === true);
  assert.equal(asked, 0);
  // Jupiter refusing to parse an amount is a bad request too, not "did not answer"
  globalThis.fetch = async () => ({ status: 400, json: async () => ({ error: 'Query parameter amount cannot be parsed: ParseIntError { kind: PosOverflow }' }) });
  await assert.rejects(rawQuote(PMC, '123456789'), e => e.badRequest === true && !e.noRoute);
  globalThis.fetch = async () => { throw new Error('no network in this test'); };
});

test('lookup answers are kept for 5 minutes, then asked again', () => {
  const t0 = 1_000_000;
  keepLookup('tokens:abc', 200, { held: [], bought: [] }, t0);
  assert.equal(cachedLookup('tokens:abc', t0 + 299e3).code, 200);
  assert.equal(cachedLookup('tokens:abc', t0 + 300e3), null);
  assert.equal(cachedLookup('tokens:abc', t0 + 1), null, 'an expired answer is gone');
  assert.equal(cachedLookup('buys:none', t0), null);
});

test('page routes: the paths the router knows, and nothing else', () => {
  for (const p of ['/', '/how', '/top', '/top/', '/r/token/GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump/1796659320']) assert.equal(spaRoute(p), true, p);
  for (const p of ['/nope', '/r/x/y/1', '/how/more', '/r/x/y/z/1796659320']) assert.equal(spaRoute(p), false, p);
});

test('"CoinGecko is busy" goes to the analysis whose own request met the 429', { timeout: 15000 }, async () => {
  let n = 0;
  globalThis.fetch = async () => (++n === 1 ? { status: 429, json: async () => ({}) } : { status: 200, json: async () => ({ solana: { usd: 60 } }) });
  const mine = { cg: 0, cached: 0, rpc: 0, jup: 0 };
  const seen = [];
  const on = who => seen.push(who);
  cgEvents.on('busy', on);
  try {
    const body = await usageScope.run(mine, () => cg('/simple/price?ids=solana&vs_currencies=usd&review7=1', { ttl: 0 }));
    assert.equal(body.solana.usd, 60);
  } finally { cgEvents.off('busy', on); globalThis.fetch = async () => { throw new Error('no network in this test'); }; }
  assert.equal(seen.length, 1);
  assert.equal(seen[0], mine, 'the event names the waiting analysis');
  const other = { cg: 0 };
  assert.notEqual(seen[0], other);
});

test('percentages just under 100 keep a decimal and never round up to 100', () => {
  assert.equal(fmtPct(99.73, { sign: false }), '99.7%');
  assert.equal(fmtPct(99.97, { sign: false }), '99.97%');
  assert.equal(fmtPct(99.9999, { sign: false }), '99.99%');
  assert.equal(fmtPct(100, { sign: false }), '100%');
  assert.equal(fmtPct(45.4, { sign: false }), '45%');
});

test('the page keeps the picked buy (tx) in its URL, its share link and its refresh; the two sellers tile has its own class', () => {
  const app = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  assert.match(app, /if \(r\.wallet && params\.tx\) q\.set\('tx', params\.tx\)/);
  assert.match(app, /resultPath\(r\.wallet, r\.mint, r\.buy\.minute, r\.window\.seconds, params\.tx\);\r?\n  const dlgShare/);
  assert.match(app, /saveCrowd\(r, resultPath\(r\.wallet, r\.mint, r\.buy\.minute, r\.window\.seconds, params\.tx\)\)/);
  assert.match(app, /if \(params\.wallet && params\.tx\) body\.buyTx = params\.tx;/);
  assert.match(app, /cls \+ ' tile-two'\)/);
  assert.doesNotMatch(app, /cls \+ ' two'\)/);
  assert.doesNotMatch(app, /About, by our count/);
});
