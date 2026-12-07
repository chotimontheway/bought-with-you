// Fixes from the fourth review: small volume bots, one rule for "sold everything", the share text medians, an
// unreadable CoinGecko answer never cached, old result files never served, the largest buy always in the list,
// requests from other sites refused, image bodies read with a cap, and a server without a key said plainly.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-review4-'));
const exDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-review4-ex-'));
process.env.BWY_NO_DOTENV = '1';
process.env.BWY_DATA_DIR = dataDir;
process.env.BWY_EXAMPLES_DIR = exDir;
process.env.COINGECKO_API_KEY = 'test-key-not-real';
delete process.env.BWY_FIXTURES; delete process.env.CG_FIXTURES;
const realFetch = globalThis.fetch;

const { isBotLike, summarize } = await import('../src/crowd.mjs');
const { headline } = await import('../src/headline.mjs');
const { medianWords, shareText } = await import('../public/share.js');
const { tokenTradesRange, CgError } = await import('../src/coingecko.mjs');
const { getResult, saveResult, errorBody, NOKEY_MESSAGE } = await import('../src/jobs.mjs');
const { RESULT_VERSION } = await import('../src/analyze.mjs');
const { buyList, apiCallerOk, readCapped } = await import('../src/server.mjs');
const { flushUsage } = await import('../src/util.mjs');

test.after(() => { flushUsage(); globalThis.fetch = realFetch; for (const d of [dataDir, exDir]) fs.rmSync(d, { recursive: true, force: true }); });

const PMC = 'GviMXQYgpdkTZJix1WDUxyhx8z8BoTMGfwWMis27pump', SOL = 'So11111111111111111111111111111111111111112';
const FROM = Date.UTC(2026, 11, 6, 10, 34) / 1000;
let block = 1;
// one trade row as CoinGecko gives it: ['b' or 's', 'HH:MM:SS' on Dec 6, tokens, usd, tx]
const row = ([s, hms, tokens, usd, tx]) => ({
  block_number: block++, block_timestamp: `2026-12-06T${hms}Z`, tx_hash: tx, kind: s === 'b' ? 'buy' : 'sell',
  from_token_address: s === 'b' ? SOL : PMC, to_token_address: s === 'b' ? PMC : SOL,
  from_token_amount: String(s === 'b' ? usd / 120 : tokens), to_token_amount: String(s === 'b' ? tokens : usd / 120), volume_in_usd: String(usd),
});

test('small volume bots on PMC (review case) are bot-like, the two real people are not', () => {
  const opts = { mint: PMC, buyUntil: FROM + 59 };
  // DcJsyn: sells at 10:34:17 in the same second as its first buy, so it held PMC from before
  const dc = [['s', '10:34:17', 3041, 1.432, 'a1'], ['b', '10:34:17', 1588, 0.757, 'a2'], ['b', '10:34:18', 1408, 0.671, 'a3'], ['s', '10:34:31', 2239, 1.059, 'a4'], ['s', '10:34:47', 1268, 0.599, 'a5'], ['s', '16:55:30', 91, 0, 'a6']].map(row);
  // 9a6dto: the same pattern one second later
  const a9 = [['s', '10:34:18', 3260, 1.535, 'b1'], ['b', '10:34:18', 1259, 0.6, 'b2'], ['b', '10:34:19', 1797, 0.857, 'b3'], ['s', '10:34:19', 2259, 1.064, 'b4'], ['s', '10:34:35', 1603, 0.758, 'b5'], ['s', '16:55:17', 222, 0, 'b6']].map(row);
  // 2gsqGK: buys and sells over and over in the first two minutes, selling far more than it bought in the window
  const g2 = [['b', '10:34:04', 3250, 1.625, 'c1'], ['b', '10:34:04', 4077, 2.039, 'c2'], ['s', '10:34:05', 6912, 3.416, 'c3'], ['s', '10:34:05', 8295, 4.097, 'c4'], ['b', '10:34:17', 2572, 1.226, 'c5'], ['b', '10:34:17', 3771, 1.798, 'c6'], ['b', '10:34:18', 1623, 0.773, 'c7'], ['s', '10:34:18', 10168, 4.789, 'c8'], ['s', '10:35:26', 3359, 1.723, 'c9']].map(row);
  for (const [name, t] of [['DcJsyn', dc], ['9a6dto', a9], ['2gsqGK', g2]]) {
    assert.equal(isBotLike(t, false, FROM, opts), true, name);
    // the old rule (no token given) let them through as people
    assert.equal(isBotLike(t, false, FROM), false, name);
  }
  // the two people: one buy, a sale 20 minutes later; one buy, a sale 6 hours later
  const p1 = [['b', '10:34:51', 3937, 1.792, 'd1'], ['s', '10:54:52', 3937, 2.072, 'd2'], ['b', '16:22:53', 7029, 1.867, 'd3'], ['s', '16:23:29', 7029, 1.304, 'd4']].map(row);
  const p2 = [['b', '10:34:19', 103816, 49.618, 'e1'], ['s', '16:58:46', 103816, 0.152, 'e2']].map(row);
  assert.equal(isBotLike(p1, false, FROM, opts), false);
  assert.equal(isBotLike(p2, false, FROM, opts), false);
  // a person who flips once inside the minute is still a person
  const flip = [['b', '10:34:10', 5000, 2, 'f1'], ['s', '10:34:40', 5000, 2.1, 'f2']].map(row);
  assert.equal(isBotLike(flip, false, FROM, opts), false);
  // a routed buy is two pool legs of one transaction: one buy, not two
  const routed = [['b', '10:34:10', 2000, 1, 'g1'], ['b', '10:34:10', 3000, 1.5, 'g1'], ['s', '10:34:30', 2500, 1.2, 'g2'], ['s', '10:34:30', 2500, 1.2, 'g2']].map(row);
  assert.equal(isBotLike(routed, false, FROM, opts), false);
  // a sale earlier in the window than its first buy there (Blep 7y5aRd sold 16 s before it bought) is bot-like
  const early = [['s', '10:34:06', 534564, 44.92, 'h1'], ['b', '10:34:22', 606334, 49.05, 'h2'], ['s', '10:34:32', 606334, 55, 'h3']].map(row);
  assert.equal(isBotLike(early, false, FROM, opts), true);
});

test('people who held from before the window, or bought again after it, and sold it all are not bots (Blep cases)', () => {
  const opts = { mint: PMC, buyUntil: FROM + 59 };
  // 745Bvb: one buy in the window, then one sale of a much bigger bag held from before
  const held = [['b', '10:34:45', 35199, 2.94, 'i1'], ['s', '10:43:35', 449418, 30.22, 'i2']].map(row);
  // 34d9sd: buys in the window and twice after it, then one sale of everything inside 10 minutes
  const more = [['b', '10:34:25', 1917930, 163.55, 'j1'], ['b', '10:35:14', 1597013, 163.5, 'j2'], ['b', '10:39:14', 2033067, 162.73, 'j3'], ['s', '10:43:49', 5548010, 294.46, 'j4']].map(row);
  // 161JGb: a buy in the window and one after, sold in two parts 10 seconds apart
  const two = [['b', '10:34:27', 62235, 5.51, 'k1'], ['b', '10:35:53', 58467, 5.5, 'k2'], ['s', '10:42:40', 58467, 3.59, 'k3'], ['s', '10:42:50', 62235, 3.92, 'k4']].map(row);
  for (const [name, t] of [['745Bvb', held], ['34d9sd', more], ['161JGb', two]]) assert.equal(isBotLike(t, false, FROM, opts), false, name);
});

test('one rule for "sold everything": partly seen sellers are told apart in the headline, as in the picture', () => {
  const w = (fate, extra = {}) => ({ fate, botLike: false, usdIn: 10, usdOut: 4, result: 0.4, minutesToExit: 5, ...extra });
  const wallets = [...Array(12)].map(() => w('sold_all')).concat([w('sold_all', { exitSeenPartly: true })]);
  const c = summarize(wallets, { crowdSize: 13 });
  assert.equal(c.soldAll, 12); assert.equal(c.partlySeenSellers, 1); assert.equal(c.medianSellers, 12);
  const r = { token: { symbol: 'Pois' }, crowd: { ...c, bots: 0 }, buy: { t: FROM, minutesAfterLaunch: null }, window: { seconds: 60 }, wallet: null, you: null };
  const s = headline(r).sentence;
  assert.match(s, /12 have sold everything, and 1 more holds nothing now but we saw only part of its sales\./);
  assert.doesNotMatch(s, /all 13 have sold/);
});

test('share text: the median time and the median result are two facts, not one', () => {
  const c = { soldAll: 40, medianSellers: 40, medianMinutesToExit: 10.43, medianExitMultiple: 0.7696, people: 54, size: 125 };
  assert.equal(medianWords(c), 'Half were out within 10 minutes. The median seller got back 0.77x.');
  assert.doesNotMatch(medianWords(c), /, at /);
  assert.equal(medianWords({ ...c, medianSellers: 30 }), 'Of the 30 sellers whose whole exit we saw, half were out within 10 minutes. The median seller got back 0.77x.');
  const t = shareText({ crowd: c, token: { symbol: 'Blep' }, window: { seconds: 60 }, wallet: 'x' }, 'https://example.org/r');
  assert.match(t, /Half were out within 10 minutes\. The median seller got back 0\.77x\./);
});

test('a 200 answer CoinGecko could not read is retried and never cached (review case: a closed window read as empty for good)', async () => {
  let calls = 0;
  const good = { data: [{ type: 'trade', attributes: { tx_hash: 'a', kind: 'buy', to_token_address: 'M', tx_from_address: 'W', block_number: 1, block_timestamp: '2026-12-05T17:09:10Z', to_token_amount: '5', volume_in_usd: '1' } }], meta: {} };
  globalThis.fetch = async () => { calls++; return calls === 1 ? { status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } } : { status: 200, json: async () => good }; };
  const now = 1796647000, from = 1796490540, to = from + 59;
  const a = await tokenTradesRange('M', from, to, { now });
  assert.equal(a.trades.length, 1, 'the second try got the real answer');
  assert.equal(calls, 2);
  const b = await tokenTradesRange('M', from, to, { now });
  assert.equal(b.trades.length, 1);
  assert.equal(calls, 2, 'the good answer came from the cache');
  // a null body left in the cache by an older version is a miss, not an empty answer
  const dir = path.join(dataDir, 'cache', 'cg');
  for (const f of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, f), JSON.stringify({ at: Date.now(), body: null }));
  const c = await tokenTradesRange('M', from, to, { now });
  assert.equal(c.trades.length, 1);
  assert.equal(calls, 3);
  globalThis.fetch = realFetch;
});

test('a result file from an older version is never served; the example of that id is', () => {
  const id = 'abcdefabcdefabcdef12', other = 'abcdefabcdefabcdef34';
  fs.writeFileSync(path.join(exDir, 'x.json'), JSON.stringify({ card: {}, result: { v: RESULT_VERSION, id, asOf: 2 } }));
  for (const i of [id, other]) fs.writeFileSync(path.join(dataDir, 'results', i + '.json'), JSON.stringify({ v: RESULT_VERSION - 1, id: i, asOf: 1 }));
  assert.equal(getResult(other), null);
  // review case: an old v2 run in data/results was served instead of the v3 example snapshot
  assert.equal(getResult(id).asOf, 2);
  saveResult({ v: RESULT_VERSION, id, asOf: 3 });
  assert.equal(getResult(id).asOf, 3);
});

test('the buy list always holds the largest buy, which the page picks first', () => {
  const all = [...Array(60)].map((_, i) => ({ t: 1000 - i, tx: 't' + i, usd: 1 }));
  all[55].usd = 500;
  const list = buyList(all, all[55]);
  assert.equal(list.length, 50);
  assert.ok(list.some(b => b.tx === 't55'));
  assert.deepEqual(list.slice(0, 49).map(b => b.tx), all.slice(0, 49).map(b => b.tx));
  // largest among the newest: the 50 newest as they are
  assert.deepEqual(buyList(all, all[3]).map(b => b.tx), all.slice(0, 50).map(b => b.tx));
});

test('the API refuses requests a browser marks as from another site', () => {
  const req = headers => ({ headers: { host: '127.0.0.1:8821', ...headers } });
  assert.equal(apiCallerOk(req({})), true, 'curl or a typed link');
  assert.equal(apiCallerOk(req({ 'sec-fetch-site': 'same-origin', origin: 'http://127.0.0.1:8821' })), true);
  assert.equal(apiCallerOk(req({ 'sec-fetch-site': 'none' })), true);
  assert.equal(apiCallerOk(req({ 'sec-fetch-site': 'cross-site' })), false, 'an img tag on another site');
  assert.equal(apiCallerOk(req({ origin: 'https://evil.example' })), false, 'a no-cors fetch from another site');
});

test('image bodies are read with a size cap', async () => {
  const body = n => new Response(new Uint8Array(n));
  assert.equal((await readCapped(body(1000), 2000)).length, 1000);
  assert.equal(await readCapped(body(5000), 2000), null);
});

test('a server without a CoinGecko key says so plainly', () => {
  const b = errorBody(new CgError('COINGECKO_API_KEY is not set', 401, 'nokey'));
  assert.deepEqual(b, { error: NOKEY_MESSAGE, code: 'nokey', status: 503 });
  assert.match(NOKEY_MESSAGE, /only the examples work/);
});
