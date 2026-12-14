// Serverless mode (Vercel Functions): the shared store (conditional writes that never lose a count), the shared
// usage counters and rate limit windows, and two instances that share one store: an analysis started on one is
// opened, streamed and limited from the other.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirBackend, setBackend, updateShared, readShared, takeShared, untakeShared, rollUsage, rateBlob, jobAlive, pickBackend, initShared, usageState } from '../src/shared.mjs';
import { addUsage, getUsage, flushUsage } from '../src/util.mjs';
import { healthTokenOk } from '../src/server.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const replayDir = path.join(root, 'test', 'fixtures', 'replay');
const meta = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(replayDir, 'e2e.json.gz')))).meta;
const blep = meta.demos.find(d => d.slug === 'blep');
const BLEP = 'GBQFgn3aJSmsG78wd1JYhhe5Nu2AdLiJqXQYeZeipump';
const W1 = 'J3ud5kYvukQw58htvCPr7Mg3Y4jQ3gNUqiLpxDjZP3ZK';
const temps = [];
const tmp = name => { const d = fs.mkdtempSync(path.join(os.tmpdir(), name)); temps.push(d); return d; };
const children = [];
test.after(() => {
  setBackend(null);
  for (const c of children) c.kill();
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

test('the store is picked from the environment: a test folder, Vercel Blob, or none', () => {
  assert.equal(pickBackend({}), null);
  assert.equal(pickBackend({ BLOB_STORE_ID: 'store_x' }).kind, 'blob');
  assert.equal(pickBackend({ BLOB_READ_WRITE_TOKEN: 'x', BWY_SHARED: '0' }), null);
  assert.equal(pickBackend({ BWY_SHARED_DIR: tmp('bwy-pick-') }).kind, 'dir');
});

test('conditional updates never lose a count when many run at once', async () => {
  setBackend(dirBackend(tmp('bwy-shared-')));
  await Promise.all(Array.from({ length: 20 }, () => updateShared('c/n.json', v => ({ n: ((v && v.n) || 0) + 1 }), { tries: 40 })));
  assert.equal((await readShared('c/n.json')).n, 20);
  // returning undefined leaves the record as it is
  assert.deepEqual(await updateShared('c/n.json', () => undefined), { n: 20 });
});

test('shared rate windows hold their maximum, give a slot back, and never write an address down', async () => {
  setBackend(dirBackend(tmp('bwy-rate-')));
  const ip = '203.0.113.7';
  const got = [];
  for (let i = 0; i < 4; i++) got.push(await takeShared('analysesIp', ip, 3600e3, 3));
  assert.deepEqual(got, [true, true, true, false]);
  await untakeShared('analysesIp', ip, 3600e3);
  assert.equal(await takeShared('analysesIp', ip, 3600e3, 3), true);
  assert.equal(await takeShared('analysesIp', '198.51.100.1', 3600e3, 3), true, 'another visitor has its own count');
  assert.ok(!rateBlob('analysesIp', ip, 3600e3).includes(ip));
  // with no store every take passes (the per instance windows are then the limit)
  setBackend(null);
  assert.equal(await takeShared('analysesIp', ip, 3600e3, 0), true);
});

test('shared usage rolls over by UTC day and month and starts from the calls made before', () => {
  const day = new Date().toISOString().slice(0, 10), month = day.slice(0, 7);
  assert.deepEqual(rollUsage(null, 3587), { total: 3587, month, cg: 0, helius: 0, jup: 0, day, cgDay: 0 });
  assert.deepEqual(rollUsage({ total: 10, month, cg: 7, helius: 1, jup: 2, day, cgDay: 5 }), { total: 10, month, cg: 7, helius: 1, jup: 2, day, cgDay: 5 });
  assert.deepEqual(rollUsage({ total: 10, month, cg: 7, helius: 1, jup: 2, day: '2000-01-01', cgDay: 5 }), { total: 10, month, cg: 7, helius: 1, jup: 2, day, cgDay: 0 });
  assert.deepEqual(rollUsage({ total: 10, month: '2000-01', cg: 7, helius: 1, jup: 2, day: '2000-01-01', cgDay: 5 }), { total: 10, month, cg: 0, helius: 0, jup: 0, day, cgDay: 0 });
});

test('CoinGecko calls of two instances add up in the shared counters, and the caps read the sum', async () => {
  const dir = tmp('bwy-usage-');
  initShared({ BWY_SHARED_DIR: dir });
  const before = getUsage();
  addUsage('cg', 5);
  // not written yet, but already counted by this instance
  assert.equal(getUsage().cgDay, before.cgDay + 5);
  await flushUsage();
  assert.equal((await readShared('usage/state.json')).cgDay, 5);
  // another instance adds 7 to the same record
  await updateShared('usage/state.json', u => ({ ...u, total: u.total + 7, cg: u.cg + 7, cgDay: u.cgDay + 7 }));
  addUsage('cg', 1);
  await flushUsage();
  const st = usageState();
  assert.equal(st.cgDay, 13);
  assert.equal(st.pending.cg, 0);
  assert.equal(getUsage().cgDay, 13);
});

test('a running marker counts only within the function limit; the health token is compared in full', () => {
  assert.equal(jobAlive({ status: 'running', at: Date.now() }), true);
  assert.equal(jobAlive({ status: 'running', at: Date.now() - 3600e3 }), false);
  assert.equal(jobAlive({ status: 'done', at: Date.now() }), false);
  assert.equal(healthTokenOk('abc123', 'abc123'), true);
  assert.equal(healthTokenOk('abc12', 'abc123'), false);
  assert.equal(healthTokenOk(undefined, 'abc123'), false);
  assert.equal(healthTokenOk('', ''), false, 'no token set: never open');
});

// Section: two instances sharing one store
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
async function instance(shared, examples, extra = {}) {
  const port = await freePort();
  const o = `http://127.0.0.1:${port}`;
  const c = spawn(process.execPath, ['test/helpers/serverless-instance.mjs'], {
    cwd: root,
    env: { ...process.env, BWY_NO_DOTENV: '1', BWY_SERVERLESS: '1', BWY_SHARED_DIR: shared, PORT: String(port), BWY_FIXTURES: replayDir, BWY_DATA_DIR: tmp('bwy-inst-'), BWY_EXAMPLES_DIR: examples, BWY_NOW: String(meta.now), COHORT_CAP: '60', PUBLIC_ORIGIN: o, HEALTH_TOKEN: 'test-health-token-0123', COINGECKO_API_KEY: '', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  c.stdout.resume(); c.stderr.resume();
  c.unref(); c.stdout.unref?.(); c.stderr.unref?.();
  children.push(c);
  const until = Date.now() + 20000;
  for (;;) {
    try { const r = await fetch(`${o}/api/health`); if (r.ok) break; } catch { /* not up yet */ }
    if (c.exitCode != null) throw new Error(`the instance exited with ${c.exitCode}`);
    if (Date.now() > until) throw new Error('the instance did not start');
    await new Promise(r => setTimeout(r, 150));
  }
  return o;
}
const post = (o, body, ip) => fetch(o + '/api/analyze', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) });

test('two instances: a run started on one is streamed, opened and rate limited on the other', { timeout: 60000 }, async () => {
  const shared = tmp('bwy-store-');
  const examples = tmp('bwy-ex-');
  fs.copyFileSync(path.join(root, 'data', 'examples', 'pmc.json'), path.join(examples, 'pmc.json'));
  const extra = { ANALYSES_PER_IP_PER_HOUR: '1' };
  const [a, b] = await Promise.all([instance(shared, examples, extra), instance(shared, examples, extra)]);
  const ip = '203.0.113.50';
  const inp = { wallet: W1, mint: BLEP, minute: blep.input.minute, window: 60 };

  const start = await post(a, inp, ip);
  assert.equal(start.status, 202);
  const { id } = await start.json();
  assert.match(id, /^[0-9a-f]{20}$/);
  const ia = start.headers.get('x-bwy-instance');

  // B never ran it: its stream waits for the result in the shared store and ends with "done"
  const ev = await fetch(`${b}/api/analyze/${id}/events`, { headers: { 'x-forwarded-for': ip } });
  assert.equal(ev.status, 200);
  assert.notEqual(ev.headers.get('x-bwy-instance'), ia, 'two separate instances');
  const text = await ev.text();
  const done = text.split('\n\n').find(x => x.startsWith('event: done'));
  assert.ok(done, 'the stream on B ends with the result');
  const result = JSON.parse(done.slice(done.indexOf('data: ') + 6));
  assert.equal(result.id, id);
  assert.equal(result.v != null, true);

  // B opens it, draws its card and answers its Blink, all from the shared copy
  const got = await fetch(`${b}/api/analyze/${id}`);
  assert.equal(got.status, 200);
  assert.equal((await got.json()).id, id);
  assert.equal((await fetch(`${b}/api/card/${id}.svg`)).status, 200);
  const act = await fetch(`${b}/api/actions/crowd?id=${id}`);
  assert.equal(act.status, 200);
  assert.equal((await act.json()).type, 'action');

  // the same request on B opens the stored result without a new run
  const again = await post(b, inp, ip);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).done, true);

  // the visitor's one analysis this hour was taken on A: B refuses a new one, though B's own window is empty
  const other = await post(b, { ...inp, window: 300 }, ip);
  assert.equal(other.status, 429);
  const refused = await other.json();
  assert.equal(refused.code, 'rate');
  // the shared window is a fixed hour: the wait runs to its end, and the header says the same
  assert.ok(refused.retryAfter > 0 && refused.retryAfter <= 3600);
  assert.equal(other.headers.get('retry-after'), String(refused.retryAfter));
  // another visitor still can (its run may fail on the recorded answers; only the limit is tested)
  const fresh = await post(b, { ...inp, window: 300 }, '198.51.100.20');
  assert.equal(fresh.status, 202);

  // the counters and the store kind only with the health token
  assert.deepEqual(await (await fetch(`${a}/api/health`)).json(), { ok: true });
  const h = await (await fetch(`${a}/api/health`, { headers: { 'x-health-token': 'test-health-token-0123' } })).json();
  assert.equal(h.serverless, true);
  assert.equal(h.shared, 'dir');
  assert.equal(h.instance, ia);
});

test('two instances: a live refresh of an example made on one is streamed, opened and reused on the other', { timeout: 60000 }, async () => {
  const shared = tmp('bwy-store-ex-');
  const examples = tmp('bwy-ex2-');
  // the Blep example, saved a week before the recorded "now", so a refresh runs again on the recorded answers
  const ex = JSON.parse(fs.readFileSync(path.join(root, 'data', 'examples', 'blep.json'), 'utf8'));
  ex.result = { ...ex.result, asOf: meta.now - 7 * 86400, marker: 'snapshot' };
  fs.writeFileSync(path.join(examples, 'blep.json'), JSON.stringify(ex));
  const [a, b] = await Promise.all([instance(shared, examples), instance(shared, examples)]);
  const ip = '203.0.113.77';
  const inp = { wallet: ex.result.input.wallet, mint: ex.result.input.mint, minute: ex.result.input.minute, window: ex.result.input.window };

  // without refresh, the example opens from its snapshot on either instance
  const plain = await post(b, inp, ip);
  assert.deepEqual(await plain.json(), { id: ex.result.id, done: true, example: true });

  const start = await post(a, { ...inp, refresh: true }, ip);
  assert.equal(start.status, 202);
  const { id, token } = await start.json();
  // the page names the token while the run streams, from the example this instance holds
  assert.equal(token.symbol, 'Blep');
  assert.equal(id, ex.result.id);

  // B holds only the snapshot: its stream waits for A's run and ends with the new result, never the snapshot
  const ev = await fetch(`${b}/api/analyze/${id}/events`, { headers: { 'x-forwarded-for': ip } });
  assert.notEqual(ev.headers.get('x-bwy-instance'), start.headers.get('x-bwy-instance'));
  const text = await ev.text();
  const done = text.split('\n\n').find(x => x.startsWith('event: done'));
  assert.ok(done, text.slice(0, 200));
  const live = JSON.parse(done.slice(done.indexOf('data: ') + 6));
  assert.equal(live.marker, undefined);
  assert.equal(live.asOf, meta.now);

  // B opens the live result by its id, and the snapshot only when asked for the example
  const got = await (await fetch(`${b}/api/analyze/${id}`)).json();
  assert.equal(got.asOf, meta.now);
  assert.equal(got.marker, undefined);
  const snap = await (await fetch(`${b}/api/analyze/${id}?example=1`)).json();
  assert.equal(snap.marker, 'snapshot');

  // a second refresh on B inside 10 minutes opens the stored run instead of paying for a new one
  const again = await post(b, { ...inp, refresh: true }, ip);
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { id, done: true, stored: true });
});
