// End to end: every demo runs through the real pipeline on recorded answers (CoinGecko, Solana RPC, Jupiter)
// and must give exactly the result the live snapshot run gave. No network is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-e2e-'));
process.env.BWY_FIXTURES = path.join(root, 'test', 'fixtures', 'replay');
process.env.BWY_DATA_DIR = dataDir;
process.env.COHORT_CAP = '60';
// every outside request goes through fetch: count them, so "no network" is really checked
let fetched = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (...a) => { fetched++; throw new Error('no network in the replay test: ' + String(a[0]).slice(0, 60)); };

const { analyze } = await import('../src/analyze.mjs');
const { fixtureMeta } = await import('../src/fixtures.mjs');
const { usageScope } = await import('../src/coingecko.mjs');
const { savedNote } = await import('../src/server.mjs');

test.after(() => { globalThis.fetch = realFetch; fs.rmSync(dataDir, { recursive: true, force: true }); });

const meta = fixtureMeta();
const strip = r => { const o = JSON.parse(JSON.stringify(r)); delete o.id; delete o.input; delete o.usage; return o; };

test('the recording has the demos', () => {
  assert.ok(Array.isArray(meta.demos) && meta.demos.length >= 3);
});

for (const d of meta.demos || []) {
  test(`replay ${d.slug}: same result as the live run`, async () => {
    const events = [];
    const usage = { cg: 0, cached: 0, rpc: 0, jup: 0 };
    const r = await usageScope.run(usage, () => analyze({ ...d.input }, { now: d.now, emit: (type, data) => events.push(type) }));
    // the recording keeps the notes as an older version worded them (present tense); savedNote is that rewording
    const expected = strip(d.expected);
    expected.notes = (expected.notes || []).map(savedNote);
    assert.deepEqual(strip(r), expected);
    assert.equal(usage.cg, 0, 'no live CoinGecko call');
    assert.ok(events.includes('crowd') && events.includes('dot') && events.includes('price'));
  });
}

test('the Blep demo numbers', async () => {
  const d = meta.demos.find(x => x.slug === 'blep');
  const r = d.expected;
  assert.equal(r.crowd.size, 125);
  assert.equal(r.crowd.followed, 60);
  assert.equal(r.you.fate, 'holding');
  assert.equal(r.buy.tx, '3etdiYDkWSzgn8vbMf9dqbRZKLwG8J546gckhBoz4iwPYBVCTwAj5semhBmCt4rPzdRQ1BzT5gHphcjDB99DaEBD');
  assert.equal(r.you.balance, 1609722.639243);
  // Jupiter quote recorded with the snapshot of 2026-12-07 (about 16:43 UTC)
  assert.equal(r.you.sellNow.sol.toFixed(4), '0.0540');
  // people who bought before the window (or again after it) and sold it all stay people, not bots
  for (const a of ['745BvbUBNroTSbGViSf7Nt878UbEHZLKpj5Y3QMHC8bu', '34d9sdC1Ge1K2fNHnLag8Wvkp17rnjgTXk71zvq9yUBN', 'BVabVxQnsHCEWiapqMUFdatKmPQ6C2buvQ5xbbcBbokP']) {
    const w = r.crowd.wallets.find(x => x.address === a);
    assert.ok(w, a);
    assert.equal(w.botLike, false, a);
  }
  // the flipper that sold in the window before its first buy there is bot-like
  const flip = r.crowd.wallets.find(x => x.address === '7y5aRdzh5ZBYDhM4qKBwXzUUjKBSBperbrgWiE7AoAHG');
  assert.ok(flip, 'the flipper is in the recording');
  assert.equal(flip.botLike, true);
  // every USD figure uses one SOL price, CoinGecko's own (fresh) SOL price
  assert.equal(r.solUsdSource, 'coingecko');
  for (const p of r.pools.filter(x => x.quote === 'SOL')) assert.equal(p.quoteUsd, p.quoteBalance * r.solUsd);
  assert.equal(r.you.sellNow.usd, r.you.sellNow.sol * r.solUsd);
  assert.equal(r.queue.counts.inProfit, 0);
});

test('the Pois demo: launch counted from the graduation, routers counted apart, anomalous note with its base', () => {
  const r = meta.demos.find(x => x.slug === 'pois').expected;
  assert.equal(r.token.launchKind, 'graduation');
  assert.match(r.headline, /days after trading opened on PumpSwap\)/);
  assert.ok(r.crowd.routers > 0);
  assert.ok(!r.crowd.wallets.some(w => w.router && !w.botLike));
  // the review's BPaF9 round trip is no longer a person "sold at a loss"
  const bp = r.crowd.wallets.find(w => w.address === 'BPaF9JM5Bet4oVxMWzcYpDca7PMm4A4uJJ1rL59M26VU');
  assert.ok(bp, 'BPaF9 is in the recording');
  assert.equal(bp.botLike, true);
  const note = r.notes.find(n => /anomalous/.test(n));
  assert.ok(note, 'the anomalous note is in the recording');
  assert.match(note, /^\d[\d,]* of the \d[\d,]* trades we used for people's figures/);
});

test('the top holder demo: its buys in that minute passed Pois straight through, and the queue uses what it holds now', () => {
  const r = meta.demos.find(x => x.slug === 'pois-top-holder').expected;
  assert.equal(r.you.fate, 'unknown');
  assert.equal(r.you.passedThrough, true);
  assert.match(r.headline, /was resold in the same transaction, so it left no bag to follow\. This wallet holds [\d,]+ Pois now from other buys\./);
  assert.equal(r.queue.you.otherBuys, true);
  assert.match(r.queue.sentence, /^This wallet holds [\d,]+ Pois now\./);
  // the share after the holders ahead comes from one curve fitted to live quotes, never a clamped 0
  const sc = r.queue.scenarios.find(s => s.key === 'profit');
  assert.equal(sc.you.modelled, true);
  assert.ok(sc.you.sol > 0 && !sc.you.emptyAfter);
});

test('the Pois demo: the three same transaction arbitrage wallets are routers, not people who held for days', () => {
  const r = meta.demos.find(x => x.slug === 'pois').expected;
  for (const a of ['AfKYtxcu3LPiryXAkGGkqgndD5d4J6BkmsxtWwF1zTzA', 'BeqmRi1iBxv5W8CexG2KiU1vvqwgu3ZaPNqw543iyU7u', '8szGUCBxWT5xBf2uwT41494TJ81UY6wjQYoZV86yUFip']) {
    const w = r.crowd.wallets.find(x => x.address === a);
    assert.ok(w, a);
    assert.equal(w.botLike, true, a); assert.equal(w.router, true, a);
  }
  // their 12 to 17 day "holds" are gone from the people's figures
  assert.ok(!r.crowd.wallets.some(w => !w.botLike && [17007.183333, 19774.116667, 24802.85].includes(w.minutesToExit)));
  // the exit queue no longer says the pool is empty for you while thousands of SOL stay in it
  for (const sc of r.queue.scenarios) assert.equal(sc.you.emptyAfter, false);
  assert.equal(r.you.timing, 'after');
});

test('the PMC demo (review case): the three small volume bots are counted with the bots, so the medians come from the two people', () => {
  const r = meta.demos.find(x => x.slug === 'pmc').expected;
  for (const a of ['DcJsynM1azjrnU4i8miZEYGRCSubh4fA7F29aw8129qP', '9a6dtoYNeG2faWJ3NeDenGNUpLH6ERbHBbyPmQW9XA1q', '2gsqGKXJCeJPyKxcmNcDHV39Kgmnb5DtKjbMaMPzPxtV']) {
    const w = r.crowd.wallets.find(x => x.address === a);
    assert.ok(w, a);
    assert.equal(w.botLike, true, a);
  }
  assert.equal(r.crowd.people, 2);
  assert.ok(r.crowd.medianExitMultiple < 0.9, 'the crowd did not break even');
  assert.match(r.headline, /Both people sold everything: one after 20 minutes at 1\.16x, the other after 6 hours at 0\.0031x\./);
});

test('replay never touches the network', () => {
  assert.equal(fetched, 0);
});
