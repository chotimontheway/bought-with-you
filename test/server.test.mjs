// The HTTP server on recorded answers: routes, input checks, an analysis streamed over SSE to its end, the exit
// queue, quotes, the unsigned swap, the Solana Action contract, security headers, rate limits, and no key in any
// response. The server runs on a free port with a temp data folder and a fixed clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { savedNote } from '../src/server.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const replayDir = path.join(root, 'test', 'fixtures', 'replay');
const bundle = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(replayDir, 'e2e.json.gz'))));
const swapBundle = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(replayDir, 'swap.json.gz'))));
const swapMeta = swapBundle.meta.swap;
// the recorded Jupiter quote the swap was built on (half the bag, so it never shares a key with the analysis)
const swapQuote = Object.values(swapBundle.jup).find(q => q && q.inAmount === swapMeta.amount);
const meta = bundle.meta;
const blep = meta.demos.find(d => d.slug === 'blep');
const BLEP = 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump';
const W1 = 'J3ud5kYvukQw58htvCPr7Mg3Y4jQ3gNUqiLpxDjZP3ZK';

// the real keys (if this checkout has them) are read only to make sure no response ever contains them
const keys = (() => {
  try {
    const env = fs.readFileSync(path.join(root, '.env'), 'utf8');
    return ['COINGECKO_API_KEY', 'HELIUS_API_KEY'].map(k => ((env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1] || '').trim()).filter(v => v.length >= 8);
  } catch { return []; }
})();
const bodies = [];

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// starts a server on a free port with its own temp data folder; returns { child, origin, dataDir }
async function startServer(extra = {}) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-server-'));
  const o = `http://127.0.0.1:${port}`;
  const c = spawn(process.execPath, ['src/server.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), BWY_FIXTURES: replayDir, BWY_DATA_DIR: dir, BWY_EXAMPLES_DIR: examplesDir, BWY_NOW: String(meta.now), COHORT_CAP: '60', PUBLIC_ORIGIN: o, ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  c.stdout.resume(); c.stderr.resume();
  // a run filtered by --test-name-pattern can skip test.after: the servers must never keep this process alive
  // or outlive it
  c.unref(); c.stdout.unref?.(); c.stderr.unref?.();
  process.once('exit', () => c.kill());
  const until = Date.now() + 20000;
  for (;;) {
    try { const r = await fetch(`${o}/api/health`); if (r.ok) break; } catch { /* not up yet */ }
    if (c.exitCode != null) throw new Error(`the server exited with ${c.exitCode}`);
    if (Date.now() > until) throw new Error('the server did not start');
    await new Promise(r => setTimeout(r, 150));
  }
  return { child: c, origin: o, dataDir: dir };
}

let child, base, dataDir, examplesDir, origin;
const extraServers = [];
test.before(async () => {
  examplesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-examples-'));
  // only the PMC example is installed, so the Blep analysis really runs
  fs.copyFileSync(path.join(root, 'data', 'examples', 'pmc.json'), path.join(examplesDir, 'pmc.json'));
  // TRUST_PROXY lets the rate limit test speak as other visitors through x-forwarded-for
  const s = await startServer({ ANALYSES_PER_IP_PER_HOUR: '4', ANALYSES_PER_HOUR: '7', TRUST_PROXY: '1', QUOTE_FALLBACKS_PER_HOUR: '2' });
  child = s.child; origin = s.origin; base = s.origin; dataDir = s.dataDir;
});
test.after(() => {
  child?.kill();
  for (const s of extraServers) { s.child.kill(); fs.rmSync(s.dataDir, { recursive: true, force: true }); }
  for (const d of [dataDir, examplesDir]) if (d) fs.rmSync(d, { recursive: true, force: true });
});

async function call(p, init = {}) {
  const r = await fetch(base + p, init);
  const text = await r.text();
  bodies.push(text);
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { r, status: r.status, json, text, h: k => r.headers.get(k) };
}
const post = (p, body, headers = {}) => call(p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('health answers ok and never a key; the budget counters only to this machine without a proxy', async () => {
  const { status, json, h } = await call('/api/health');
  assert.equal(status, 200);
  assert.equal(json.ok, true);
  // this test server runs behind TRUST_PROXY, so every request may be a visitor: no counters
  assert.deepEqual(json, { ok: true });
  const { isLocalAddress } = await import('../src/server.mjs');
  assert.equal(isLocalAddress('127.0.0.1', { trust: false }), true);
  assert.equal(isLocalAddress('::1', { trust: false }), true);
  assert.equal(isLocalAddress('127.0.0.1', { trust: true }), false);
  assert.equal(isLocalAddress('203.0.113.9', { trust: false }), false);
  assert.match(h('content-security-policy'), /default-src 'self'/);
  assert.match(h('content-security-policy'), /connect-src 'self'/);
  assert.equal(h('x-content-type-options'), 'nosniff');
});

test('examples list the installed snapshot cards', async () => {
  const { status, json } = await call('/api/examples');
  assert.equal(status, 200);
  assert.equal(json.length, 1);
  assert.equal(json[0].symbol, 'PMC');
  assert.match(json[0].id, /^[0-9a-f]{20}$/);
  const r = await call(`/api/analyze/${json[0].id}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.token.symbol, 'PMC');
});

test('static files and the single page fallback, with no path escape', async () => {
  for (const p of ['/', '/r/x/y/1796659320', '/how', '/top', '/how/']) {
    const r = await call(p);
    assert.equal(r.status, 200, p);
    assert.match(r.h('content-type'), /text\/html/);
    assert.ok(r.h('content-security-policy'));
  }
  // a path the page does not know gets the page (it shows "This page does not exist") with a real 404
  for (const p of ['/nope', '/r/x/y/1', '/how/more']) {
    const r = await call(p);
    assert.equal(r.status, 404, p);
    assert.match(r.h('content-type'), /text\/html/);
  }
  // share images are absolute URLs on PUBLIC_ORIGIN (crawlers do not resolve relative ones)
  const page = (await call('/')).text;
  assert.ok(page.includes(`<meta property="og:image" content="${origin}/img/og.png">`), 'og:image absolute');
  assert.ok(page.includes(`<meta name="twitter:image" content="${origin}/img/og.png">`), 'twitter:image absolute');
  assert.equal((await call('/..%2f..%2fpackage.json')).status, 404);
  // the URL parser folds /%2e%2e/.env into /.env, a path without an extension: it gets the page, never the file
  for (const p of ['/%2e%2e/.env', '/.env']) { const r = await call(p); assert.ok(!/COINGECKO|HELIUS/.test(r.text), p); }
  assert.equal((await call('/src/server.mjs')).status, 404);
  assert.equal((await call('/%2e%2e/package.json')).status, 404);
  assert.equal((await call('/api/nothing')).status, 404);
});

test('bad input is refused with a plain error', async () => {
  const bad = 'not-an-address';
  for (const [p, init] of [
    [`/api/wallet/${bad}/tokens`],
    [`/api/wallet/${W1}/buys?mint=${bad}`],
    [`/api/queue?mint=${bad}`],
    [`/api/quote?mint=${BLEP}&amount=1.5`],
    [`/api/quote?mint=${bad}&amount=100`],
    ['/api/tx/xyz'],
    [`/api/token/${bad}/peak`],
  ]) {
    const r = await call(p, init);
    assert.equal(r.status, 400, p);
    assert.equal(typeof r.json.error, 'string');
  }
  assert.equal((await post('/api/analyze', { mint: bad })).status, 400);
  assert.equal((await post('/api/analyze', { wallet: bad, mint: BLEP })).status, 400);
  assert.equal((await post('/api/analyze', { mint: BLEP })).status, 400, 'no wallet and no minute');
  assert.equal((await post('/api/analyze', { wallet: W1, mint: BLEP, window: 120 })).status, 400);
  assert.equal((await post('/api/analyze', { wallet: W1, mint: BLEP, buyTx: 'zz' })).status, 400);
  assert.equal((await call('/api/analyze', { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await post('/api/analyze', { wallet: W1, mint: BLEP }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/swap', { mint: BLEP, wallet: bad, amount: '1' })).status, 400);
  assert.equal((await post('/api/swap', { mint: BLEP, wallet: W1, amount: '-5' })).status, 400);
  assert.equal((await call('/api/analyze/zzz')).status, 404);
  assert.equal((await call('/api/analyze/0123456789abcdef0123')).status, 404);
});

let blepId;
test('an analysis runs and streams step, crowd, dot, price and done over SSE', async () => {
  const start = await post('/api/analyze', { wallet: W1, mint: BLEP, minute: blep.input.minute, window: 60 });
  assert.equal(start.status, 202);
  blepId = start.json.id;
  assert.equal(blepId, blep.id);
  const res = await fetch(`${base}/api/analyze/${blepId}/events`);
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const text = await res.text();
  bodies.push(text);
  const events = text.split('\n\n').filter(Boolean).map(b => {
    const type = (b.match(/^event: (.*)$/m) || [])[1];
    const data = (b.match(/^data: (.*)$/m) || [])[1];
    return { type, data: data ? JSON.parse(data) : null };
  });
  const types = new Set(events.map(e => e.type));
  for (const t of ['step', 'crowd', 'dot', 'price', 'done']) assert.ok(types.has(t), t);
  const dots = events.filter(e => e.type === 'dot').flatMap(e => e.data.wallets);
  assert.equal(dots.length, 60);
  const done = events.find(e => e.type === 'done').data;
  const strip = r => { const o = JSON.parse(JSON.stringify(r)); delete o.id; delete o.input; delete o.usage; return o; };
  // the recording keeps the notes as an older version worded them; only their wording changed since
  assert.deepEqual(strip(done), { ...strip(blep.expected), notes: blep.expected.notes.map(savedNote) });
  assert.equal(done.usage.cgCalls, 0);
  const again = await call(`/api/analyze/${blepId}`);
  assert.equal(again.status, 200);
  assert.equal(again.json.headline, blep.expected.headline);
  // a repeat request inside 10 minutes is answered from the cache
  const repeat = await post('/api/analyze', { wallet: W1, mint: BLEP, minute: blep.input.minute, window: 60 });
  assert.equal(repeat.status, 200);
  assert.equal(repeat.json.done, true);
  // a finished analysis still streams its result
  const late = await (await fetch(`${base}/api/analyze/${blepId}/events`)).text();
  assert.match(late, /^event: done/m);
});

test('the share card has a generous per visitor limit, and a stored id is not read from disk without one', async () => {
  const ip = { 'x-forwarded-for': '10.0.7.7' };
  let last = 200, n = 0;
  for (; n < 260 && last === 200; n++) last = (await fetch(`${base}/api/card/${blepId}.svg`, { headers: ip })).status;
  assert.equal(last, 429);
  assert.equal(n, 241, 'the 241st card in a minute is refused');
  // another visitor is not affected
  assert.equal((await fetch(`${base}/api/card/${blepId}.svg`, { headers: { 'x-forwarded-for': '10.0.7.8' } })).status, 200);
});

test('share card and Solana Action for the result', async () => {
  const card = await call(`/api/card/${blepId}.svg`);
  assert.equal(card.status, 200);
  assert.equal(card.h('content-type'), 'image/svg+xml');
  assert.match(card.text, /Data from CoinGecko/);
  assert.match(card.text, /Blep/);

  const get = await call(`/api/actions/crowd?id=${blepId}`);
  assert.equal(get.status, 200);
  const a = get.json;
  assert.equal(a.type, 'action');
  assert.equal(a.icon, `${origin}/api/card/${blepId}.svg`);
  assert.ok(/^https?:\/\//.test(a.icon), 'absolute icon URL');
  for (const k of ['title', 'description', 'label']) assert.equal(typeof a[k], 'string');
  assert.ok(a.links.actions.length >= 1);
  for (const l of a.links.actions) { assert.equal(l.type, 'external-link'); assert.equal(typeof l.label, 'string'); assert.ok(l.href.startsWith('/api/actions/')); }
  assert.equal(get.h('access-control-allow-origin'), '*');
  assert.equal(get.h('x-action-version'), '2.4');
  assert.equal(get.h('x-blockchain-ids'), 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
  assert.match(get.h('access-control-allow-headers'), /X-Accept-Action-Version/);
  assert.match(get.h('access-control-expose-headers'), /X-Action-Version/);

  const open = await post(a.links.actions[0].href, { account: W1 });
  assert.equal(open.status, 200);
  assert.equal(open.json.type, 'external-link');
  assert.equal(open.json.externalLink, `${origin}/r/${W1}/${BLEP}/${blep.input.minute}?w=60`);
  const mine = await post(a.links.actions[1].href, { account: W1 });
  assert.equal(mine.json.type, 'external-link');
  assert.equal(mine.json.externalLink, `${origin}/?wallet=${W1}&mint=${BLEP}`);
  assert.equal((await post(a.links.actions[1].href, { account: 'nope' })).status, 400);

  const byRef = await call(`/api/actions/crowd?ref=${encodeURIComponent(`/r/${W1}/${BLEP}/${blep.input.minute}?w=60`)}`);
  assert.equal(byRef.json.title, 'Bought With You: Blep');

  const opt = await fetch(`${base}/api/actions/crowd`, { method: 'OPTIONS' });
  assert.equal(opt.status, 200);
  assert.equal(opt.headers.get('access-control-allow-methods'), 'GET,POST,PUT,OPTIONS');
  assert.equal(opt.headers.get('x-action-version'), '2.4');
  const aj = await call('/actions.json');
  assert.deepEqual(aj.json.rules[0], { pathPattern: '/r/**', apiPath: '/api/actions/crowd?ref=/r/**' });
  assert.equal(aj.h('access-control-allow-origin'), '*');
  // CORS is only open on the actions routes
  assert.equal((await call('/api/health')).h('access-control-allow-origin'), null);
  assert.equal((await call('/api/actions/crowd?id=0123456789abcdef0123')).status, 404);
});

test('check-in: a saved crowd read again on Solana, compared with its bags, never a key', async () => {
  const saved = (await call(`/api/analyze/${blepId}`)).json;
  const r = await call(`/api/analyze/${blepId}/pulse`);
  assert.equal(r.status, 200, r.text);
  const p = r.json;
  assert.equal(p.id, blepId);
  assert.equal(p.followed, saved.crowd.wallets.length);
  // the recorded balances are the ones the analysis read, so every holder kept the bag and nobody changed
  const holders = saved.crowd.wallets.filter(w => w.left > 0 && !w.botLike).length;
  assert.equal(p.holdersThen, holders);
  assert.equal(p.people.kept, holders);
  assert.equal(p.people.gone + p.people.part, 0);
  assert.deepEqual(p.changed.filter(x => x.change !== 'back'), []);
  const total = o => Object.values(o).reduce((a, b) => a + b, 0);
  assert.equal(total(p.people) + total(p.bots), saved.crowd.wallets.length);
  assert.equal(p.you.change, 'same');
  assert.equal(p.you.now, saved.you.balance);
  assert.equal(p.price.then, saved.token.priceUsd);
  assert.ok(p.price.now > 0);
  assert.equal((await call('/api/analyze/0123456789abcdef0123/pulse')).status, 404);
  assert.equal((await call(`/api/analyze/${blepId}/pulse`, { method: 'POST' })).status, 405);
});

test('quote and exit queue from recorded answers', async () => {
  const q = await call(`/api/quote?mint=${BLEP}&amount=1609722639243&slippageBps=300`);
  assert.equal(q.status, 200);
  assert.equal(q.json.estimate, false);
  assert.equal(q.json.outSol.toFixed(4), blep.expected.you.sellNow.sol.toFixed(4));
  assert.ok(Array.isArray(q.json.route));
  const queue = await call(`/api/queue?mint=${BLEP}&amount=1609722639243`);
  assert.equal(queue.status, 200);
  assert.equal(queue.json.scenarios.length, 3);
  assert.equal(queue.json.counts.inProfit, 0);
  assert.equal(queue.json.scenarios.find(s => s.key === 'first').you.sol.toFixed(4), blep.expected.you.sellNow.sol.toFixed(4));
});

test('swap: an unsigned transaction for the analysed wallet only, never more than it holds', async () => {
  const s = await post('/api/swap', { mint: swapMeta.mint, wallet: swapMeta.wallet, amount: swapMeta.amount, slippageBps: 300 });
  assert.equal(s.status, 200, s.text);
  const bytes = Buffer.from(s.json.transaction, 'base64');
  assert.ok(bytes.length > 200);
  assert.equal(typeof s.json.lastValidBlockHeight, 'number');
  assert.equal(s.json.quote.outSol, +swapQuote.outAmount / 1e9);
  assert.equal(s.json.quote.inAmount, swapMeta.amount);
  // one unit more than the wallet holds on chain
  const tooMuch = await post('/api/swap', { mint: swapMeta.mint, wallet: swapMeta.wallet, amount: String(BigInt(blep.expected.you.balanceRaw) + 1n) });
  assert.equal(tooMuch.status, 400);
  assert.equal(tooMuch.json.code, 'too_much');
  assert.equal((await post('/api/swap', { mint: swapMeta.mint, wallet: swapMeta.wallet, amount: swapMeta.amount }, { origin: 'https://evil.example' })).status, 403);
});

test('image proxy only fetches from CoinGecko hosts', async () => {
  assert.equal((await call('/api/img?url=' + encodeURIComponent('https://example.com/a.png'))).status, 400);
  assert.equal((await call('/api/img?url=' + encodeURIComponent('http://assets.geckoterminal.com/a.png'))).status, 400);
  assert.equal((await call('/api/img?url=nonsense')).status, 400);
});

test('a failed analysis tells the visitor a plain message, never the upstream text', async () => {
  // a token minute with nothing recorded: the replay answers "not in fixtures", which must not reach the page
  const ip = { 'x-forwarded-for': '10.0.0.50' };
  const start = await post('/api/analyze', { mint: W1, minute: blep.input.minute, window: 60 }, ip);
  assert.equal(start.status, 202, start.text);
  let r;
  for (let i = 0; i < 50; i++) { r = await call(`/api/analyze/${start.json.id}`); if (r.status !== 202) break; await new Promise(res => setTimeout(res, 100)); }
  assert.ok(r.status >= 400, String(r.status));
  assert.ok(!/fixtures|CoinGecko \d|onchain|\//.test(r.json.error), r.json.error);
  const sse = await (await fetch(`${base}/api/analyze/${start.json.id}/events`)).text();
  assert.ok(!/fixtures|onchain/.test(sse));
});

test('rate limits: new analyses per IP per hour, quotes per minute', async () => {
  // the Blep analysis above was the first; three more different analyses are let in, the next is refused
  const codes = [];
  for (const w of [300, 900]) codes.push((await post('/api/analyze', { wallet: W1, mint: BLEP, minute: blep.input.minute, window: w })).status);
  codes.push((await post('/api/analyze', { mint: BLEP, minute: blep.input.minute, window: 60 })).status);
  const fifth = await post('/api/analyze', { mint: BLEP, minute: blep.input.minute + 60, window: 60 });
  assert.deepEqual(codes, [202, 202, 202]);
  assert.equal(fifth.status, 429);
  assert.equal(fifth.json.code, 'rate');
  assert.match(fifth.json.error, /^Limit of 4/);
  // the refusal says how long to wait, so the page can say it and lock its Try again button
  assert.ok(fifth.json.retryAfter > 0 && fifth.json.retryAfter <= 3600, 'retryAfter in seconds');
  assert.equal(fifth.h('retry-after'), String(fifth.json.retryAfter));
  assert.match(fifth.json.error, /You can start another in about \d+ minutes?\./);
  // requests refused by the per visitor limit do not use up the server wide slots (7 an hour here, 5 used:
  // Blep, the three above and the failed analysis)
  for (let i = 0; i < 10; i++) assert.equal((await post('/api/analyze', { mint: BLEP, minute: blep.input.minute + 120 + 60 * i, window: 60 })).status, 429);
  const other = (ip, k) => post('/api/analyze', { mint: BLEP, minute: blep.input.minute + 3600 + 60 * k, window: 60 }, { 'x-forwarded-for': ip });
  assert.equal((await other('10.0.0.1', 1)).status, 202, 'another visitor still gets in');
  assert.equal((await other('10.0.0.2', 2)).status, 202);
  const full = await other('10.0.0.3', 3);
  assert.equal(full.status, 429);
  assert.match(full.json.error, /^We take a limited number/);
  // and that refusal gave back the visitor's own slot
  assert.equal((await other('10.0.0.3', 4)).status, 429);
  let last = 200;
  for (let i = 0; i < 31 && last !== 429; i++) last = (await call(`/api/quote?mint=${BLEP}&amount=1609722639243`)).status;
  assert.equal(last, 429);
});

test('a stored result older than 10 minutes opens as it is, without a new run', async () => {
  // a result made by the current code, stored two hours before the server clock
  const inp = { wallet: W1, mint: BLEP, buyTx: null, minute: blep.input.minute - 86400, window: 60 };
  const stored = { ...blep.expected, asOf: meta.now - 7200, input: { ...inp, cap: 60 } };
  // the same id the server computes (analyze.mjs resultId)
  const id = crypto.createHash('sha1').update([inp.wallet, inp.mint, String(inp.minute), 60, 60].join('|')).digest('hex').slice(0, 20);
  stored.id = id;
  fs.writeFileSync(path.join(dataDir, 'results', id + '.json'), JSON.stringify(stored));
  const r = await post('/api/analyze', { wallet: W1, mint: BLEP, minute: inp.minute, window: 60 });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.id, r.json.done, r.json.stored], [id, true, true]);
  assert.equal((await call(`/api/analyze/${id}`)).json.asOf, meta.now - 7200);
});

test('bad input: a null JSON body, a broken escape, a minute in the future or too old', async () => {
  for (const p of ['/api/analyze', '/api/swap']) {
    const r = await call(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'null' });
    assert.equal(r.status, 400, p);
    assert.equal(r.json.code, 'bad_json');
  }
  const mine = await call(`/api/actions/crowd/mine?mint=${BLEP}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'null' });
  assert.equal(mine.status, 400);
  assert.equal(mine.h('access-control-allow-origin'), '*', 'actions errors keep their CORS headers');
  const esc = await call('/x%E0%A4%A.js');
  assert.equal(esc.status, 400);
  const future = await post('/api/analyze', { mint: BLEP, minute: meta.now + 86400, window: 60 });
  assert.equal(future.status, 400);
  assert.equal(future.json.code, 'bad_minute');
  const old = await post('/api/analyze', { mint: BLEP, minute: meta.now - 200 * 86400, window: 60 });
  assert.equal(old.status, 400);
  assert.equal(old.json.code, 'too_old', 'the page shows its "too old" card for this code');
});

test('the quote estimate from CoinGecko has a server wide limit', async () => {
  // an amount Jupiter was never asked for falls back to the pool estimate (2 an hour in this test server)
  const codes = [];
  for (let i = 1; i <= 3; i++) codes.push((await call(`/api/quote?mint=${W1}&amount=${i}`, { headers: { 'x-forwarded-for': '10.0.1.' + i } })).status);
  assert.deepEqual(codes.slice(0, 2).map(c => c !== 503), [true, true]);
  assert.equal(codes[2], 503);
});

test('examples open from their snapshot whatever COHORT_CAP the server runs with', async () => {
  const s = await startServer({ COHORT_CAP: '150' });
  extraServers.push(s);
  const pmc = JSON.parse(fs.readFileSync(path.join(examplesDir, 'pmc.json'), 'utf8')).result;
  const r = await fetch(`${s.origin}/api/analyze`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet: pmc.input.wallet, mint: pmc.input.mint, minute: pmc.input.minute, window: 60 }) });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.deepEqual([j.id, j.done, j.example], [pmc.id, true, true]);
  const a = await (await fetch(`${s.origin}/api/actions/crowd?ref=${encodeURIComponent(`/r/${pmc.input.wallet}/${pmc.input.mint}/${pmc.input.minute}?w=60`)}`)).json();
  assert.equal(a.title, `Bought With You: ${pmc.token.symbol}`);
});

test('with no CoinGecko key a new analysis is refused at once (503 nokey), and fields of the wrong type are a 400', async () => {
  const s = await startServer({ BWY_FIXTURES: '', COINGECKO_API_KEY: '', BWY_NO_DOTENV: '1' });
  extraServers.push(s);
  const post2 = body => fetch(`${s.origin}/api/analyze`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const r = await post2({ wallet: W1, mint: BLEP, minute: meta.now - 7200, window: 300 });
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, 'nokey');
  const bad = await post2({ mint: { toString: 1 } });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'bad_input');
});

test('a foreign Host header is refused (DNS rebinding), the actions routes stay open', async () => {
  const http = await import('node:http');
  const u = new URL(base);
  const raw = (p, host, method = 'GET', body = null) => new Promise((resolve, reject) => {
    const rq = http.request({ hostname: u.hostname, port: u.port, path: p, method, headers: { host, ...(body ? { 'content-type': 'application/json', origin: `http://${host}` } : {}) } }, rs => { let t = ''; rs.on('data', c => { t += c; }); rs.on('end', () => resolve({ status: rs.statusCode, text: t })); });
    rq.on('error', reject);
    rq.end(body);
  });
  assert.equal((await raw('/api/health', `rebind.attacker.example:${u.port}`)).status, 421);
  assert.equal((await raw('/api/analyze', `rebind.attacker.example:${u.port}`, 'POST', JSON.stringify({ mint: 'bad' }))).status, 421);
  assert.equal((await raw('/', `rebind.attacker.example:${u.port}`)).status, 421);
  assert.equal((await raw('/api/health', `127.0.0.1:${u.port}`)).status, 200);
  assert.equal((await raw('/api/health', `localhost:${u.port}`)).status, 200);
  assert.equal((await raw('/actions.json', `rebind.attacker.example:${u.port}`)).status, 200);
});

test('Solana Actions errors keep the { message } shape, a broken JSON body too', async () => {
  const r = await call(`/api/actions/crowd/mine?mint=${BLEP}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'notjson' });
  assert.equal(r.status, 400);
  assert.equal(typeof r.json.message, 'string');
  assert.equal(r.json.error, undefined);
  assert.equal(r.h('access-control-allow-origin'), '*');
});

test('an example opens from its snapshot even after a live refresh was stored under its id', async () => {
  const pmc = JSON.parse(fs.readFileSync(path.join(examplesDir, 'pmc.json'), 'utf8')).result;
  // a refreshed run saved under the same id
  fs.writeFileSync(path.join(dataDir, 'results', pmc.id + '.json'), JSON.stringify({ ...pmc, asOf: pmc.asOf + 3600, marker: 'live refresh' }));
  const live = await call(`/api/analyze/${pmc.id}`);
  assert.equal(live.json.marker, 'live refresh');
  const ex = await call(`/api/analyze/${pmc.id}?example=1`);
  assert.equal(ex.json.marker, undefined);
  assert.equal(ex.json.asOf, pmc.asOf);
  // an example's headline is said as of its snapshot, never "now"
  assert.match(ex.json.headline, /at the save \(Dec \d+, \d\d:\d\d UTC\)/);
  assert.doesNotMatch(ex.json.headline, /\bnow\b|today/);
  fs.rmSync(path.join(dataDir, 'results', pmc.id + '.json'));
});

test('a shared link opened cold never starts a paid analysis: { peek: true } asks for a click first', async () => {
  const minute = blep.input.minute + 7 * 86400 - 3600;
  const r = await post('/api/analyze', { mint: BLEP, minute: blep.input.minute - 2 * 86400, window: 60, peek: true }, { 'x-forwarded-for': '10.9.9.9' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.done, false);
  assert.equal(r.json.needsRun, true);
  // nothing was started under that id
  assert.equal((await call(`/api/analyze/${r.json.id}`)).status, 404);
  // a stored example still opens at once with peek
  const ex = JSON.parse(fs.readFileSync(path.join(root, 'data', 'examples', 'pmc.json'), 'utf8')).result;
  const e = await post('/api/analyze', { wallet: ex.input.wallet, mint: ex.input.mint, minute: ex.input.minute, window: 60, peek: true });
  assert.deepEqual([e.json.done, e.json.example], [true, true]);
  assert.ok(minute);
});

test('reading results has a per visitor limit', async () => {
  let last = 200;
  for (let i = 0; i < 125 && last !== 429; i++) last = (await call(`/api/analyze/${'0'.repeat(20)}`, { headers: { 'x-forwarded-for': '10.7.7.7' } })).status;
  assert.equal(last, 429);
});

test('no response body contains an API key', () => {
  assert.ok(bodies.length > 30);
  for (const k of keys) for (const b of bodies) assert.ok(!b.includes(k), 'a key appeared in a response');
});

test('a signature that decodes to fewer or more than 64 bytes is a bad request, not a failure', async () => {
  const r = await call('/api/tx/' + 'z'.repeat(90));
  assert.equal(r.status, 400);
  assert.equal(r.json.code, 'bad_tx');
  const { isTxSignature } = await import('../src/solana.mjs');
  assert.equal(isTxSignature('z'.repeat(90)), false);
  assert.equal(isTxSignature(blep.expected.buy.tx), true);
});

test('token names from CoinGecko are decoded from HTML entities once', async () => {
  const { cleanText } = await import('../src/util.mjs');
  assert.equal(cleanText('Hims &amp; Hers Health'), 'Hims & Hers Health');
  assert.equal(cleanText('Trump Media &amp; Technology Group Corp. Common Stock &#39;DJT&#39; &quot;x&quot; &lt;b&gt;'), 'Trump Media & Technology Group Corp. Common Stock \'DJT\' "x" <b>');
  // decoded once: an escaped entity stays the literal text
  assert.equal(cleanText('A &amp;lt; B'), 'A &lt; B');
  assert.equal(cleanText(null), null);
});

test('the page: /index.html is the page with absolute share links, crowd links unfurl as their crowd, favicon.ico exists', async () => {
  const idx = await call('/index.html');
  assert.equal(idx.status, 200);
  assert.match(idx.text, new RegExp(`<meta property="og:image" content="${origin}/img/og.png"`));
  assert.match(idx.text, new RegExp(`<meta name="twitter:image" content="${origin}/img/og.png"`));
  assert.match(idx.text, new RegExp(`<meta property="og:url" content="${origin}/">`));
  const home = await call('/');
  assert.match(home.text, /<title>Bought With You: see who bought in the same minute as you<\/title>/);
  // the PMC example is installed: its link carries its own title, description and canonical link
  const pmc = JSON.parse(fs.readFileSync(path.join(examplesDir, 'pmc.json'), 'utf8')).result;
  const link = `/r/${pmc.input.wallet}/${pmc.input.mint}/${pmc.input.minute}?w=${pmc.input.window}`;
  const page = await call(link);
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>PMC crowd: Bought With You<\/title>/);
  assert.match(page.text, /<meta property="og:title" content="PMC crowd: Bought With You">/);
  assert.match(page.text, /<meta property="og:description" content="You and 16 others bought PMC in the same minute[^"]*Data from CoinGecko\.">/);
  assert.match(page.text, new RegExp(`<meta property="og:url" content="${origin}${link.replace(/[?]/g, '\\?')}">`));
  assert.match(page.text, new RegExp(`<meta property="og:image" content="${origin}/img/og.png"`));
  assert.doesNotMatch(page.text.slice(0, page.text.indexOf('</head>')), /\bnow\b/);
  // a crowd we have no result for says what it would show: the token by name when this server knows it, the
  // wallet in full and the minute in UTC
  const unknown = await call(`/r/${pmc.input.wallet}/${pmc.input.mint}/${pmc.input.minute + 60}?w=60`);
  assert.match(unknown.text, /<meta property="og:title" content="PMC crowd for one buy: Bought With You">/);
  assert.ok(unknown.text.includes(`<meta property="og:description" content="Who bought PMC in the same minute as wallet ${pmc.input.wallet} (`));
  assert.match(unknown.text, /UTC\), and what they did next\. Data from CoinGecko\.">/);
  const other = await call(`/r/token/So11111111111111111111111111111111111111112/${pmc.input.minute}?w=300`);
  assert.match(other.text, /<meta property="og:title" content="Crowd for one minute: Bought With You">/);
  assert.match(other.text, /content="Who bought this token in the 5 minutes from \w{3} \d+, \d\d:\d\d UTC, and what they did next\./);
  const ico = await fetch(`${base}/favicon.ico`);
  assert.equal(ico.status, 200);
  assert.equal(ico.headers.get('content-type'), 'image/x-icon');
});

test('the share card carries its fonts, the You marker and the time its numbers are from; the Blink says it too', async () => {
  const card = await call(`/api/card/${blepId}.svg`);
  assert.equal(card.status, 200);
  assert.match(card.text, /@font-face\{font-family:'BWY Display'[^}]*src:url\(data:font\/woff2;base64,/);
  assert.match(card.text, />You<\/text>/);
  assert.match(card.text, /Numbers as of Dec \d+, \d\d:\d\d UTC/);
  assert.match(card.h('content-security-policy'), /font-src data:/);
  assert.doesNotMatch(card.text, /<script|https?:\/\/(?!www\.w3\.org)/);
  const a = await call(`/api/actions/crowd?id=${blepId}`);
  assert.match(a.json.description, /As of Dec \d+, \d\d:\d\d UTC\. Data from CoinGecko\.$/);
});

test('a token address pasted as a wallet is named as a token, with no lookup or CoinGecko call spent', async () => {
  const ip = { 'x-forwarded-for': '10.20.30.40' };
  const r = await call(`/api/wallet/${BLEP}/tokens`, { headers: ip });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.isMint, true);
  assert.equal(r.json.empty, true);
  assert.deepEqual([r.json.held, r.json.bought], [[], []]);
  // the token by name, from the result this server already holds
  assert.equal(r.json.token.symbol, 'Blep');
  // a wallet is still read as a wallet
  const w = await call(`/api/wallet/${W1}/tokens`, { headers: ip });
  assert.notEqual(w.json && w.json.isMint, true);
});

test('a link not run yet names its token when the server knows it, without a lookup', async () => {
  const r = await post('/api/analyze', { wallet: W1, mint: BLEP, minute: blep.input.minute - 3 * 86400, window: 60, peek: true }, { 'x-forwarded-for': '10.9.9.10' });
  assert.equal(r.json.needsRun, true);
  assert.equal(r.json.token.symbol, 'Blep');
  // a token this server has never seen: no name, and nothing is read for it
  const u = await post('/api/analyze', { mint: 'So11111111111111111111111111111111111111112', minute: blep.input.minute, window: 60, peek: true }, { 'x-forwarded-for': '10.9.9.10' });
  assert.equal(u.json.needsRun, true);
  assert.equal(u.json.token, null);
});

test('refused queue checks and check-ins say how long to wait, in the header and the body', async () => {
  const ip = { 'x-forwarded-for': '10.44.44.44' };
  let q;
  for (let i = 0; i < 4; i++) q = await call(`/api/queue?mint=${BLEP}&amount=1609722639243`, { headers: ip });
  assert.equal(q.status, 429);
  assert.equal(q.json.code, 'rate');
  assert.ok(q.json.retryAfter > 0 && q.json.retryAfter <= 600, String(q.json.retryAfter));
  assert.equal(q.h('retry-after'), String(q.json.retryAfter));
  assert.match(q.json.error, /^Too many queue checks\. Please wait about \d+ minutes?\.$/);
  let p;
  for (let i = 0; i < 5; i++) p = await call(`/api/analyze/${blepId}/pulse`, { headers: ip });
  assert.equal(p.status, 429);
  assert.ok(p.json.retryAfter > 0 && p.json.retryAfter <= 600);
  assert.equal(p.h('retry-after'), String(p.json.retryAfter));
});
