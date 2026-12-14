// Review 9 (live findings, Dec 14): examples and saved results say "at the save" (with its date) where a fresh
// result says "now"; the exit queue, replay and crowd words follow; the analysis limit says how long to wait.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.BWY_NO_DOTENV = '1';
const root = fileURLToPath(new URL('..', import.meta.url));
const ui = await import('../public/ui.js');
const Q = await import('../public/queue.js');
const { momentWords } = await import('../public/replay.js');
const { fateWords, walletLine } = await import('../public/crowd.js');
const { analysisLimitWords, sharedRetryIn, waitWords, asServed, crowdMeta, withMeta } = await import('../src/server.mjs');
const ex = slug => JSON.parse(fs.readFileSync(path.join(root, 'data', 'examples', slug + '.json'), 'utf8')).result;
const NOW_WORDS = /\bnow\b|right now|today/i;

test('timeWords: a fresh result says now, an example or an old result says when it was saved', () => {
  const fresh = ui.timeWords({ asOf: Date.now() / 1000 - 30 });
  assert.equal(fresh.saved, false);
  assert.equal(fresh.at, 'now');
  const asOf = Date.UTC(2026, 11, 7, 16, 46) / 1000;
  const e = ui.timeWords({ asOf }, true);
  assert.equal(e.saved, true);
  assert.equal(e.date, 'Dec 7, 16:46 UTC');
  assert.equal(e.when, 'when this example was saved (Dec 7, 16:46 UTC)');
  assert.equal(e.price, 'the price at the save');
  assert.equal(ui.timeWords({ asOf: Date.now() / 1000 - 3600 }).when.startsWith('when this was saved ('), true);
});

test('the exit queue on a saved example never says today or right now', () => {
  const tw = ui.timeWords(ex('pois'), true);
  const q = ex('pois').queue;
  for (const sc of q.scenarios) {
    const s = Q.scenarioSentence(q, sc, 'Pois', tw);
    assert.doesNotMatch(s, NOW_WORDS, s);
  }
  // the live wording is kept for a fresh result
  assert.match(Q.scenarioSentence(q, q.scenarios[0], 'Pois', ui.timeWords({ asOf: Date.now() / 1000 })), /today's price/);
  const held = ex('pois-top-holder').queue;
  if (held && held.you && held.you.otherBuys) assert.match(Q.otherBuysWords(held, 'Pois', tw), /held .* at the save/);
});

test('replay end, crowd tooltips: at the save for a saved result', () => {
  const tw = ui.timeWords(ex('blep'), true);
  assert.equal(momentWords(100, true, tw), 'At the save');
  assert.equal(momentWords(100, true), 'Now');
  const w = { fate: 'holding', usdIn: 10, sellNowUsd: 2 };
  assert.match(walletLine(w, tw), /what is left sold for about 2\.00 USD at the save/);
  assert.match(walletLine(w), /what is left sells for about 2\.00 USD/);
  assert.match(fateWords({ fate: 'sold_all', exitSeenPartly: true }, tw), /^Held nothing at the save/);
});

test('examples are served with their headline as of the snapshot, and their link preview too', () => {
  for (const slug of ['blep', 'pois', 'pmc', 'pois-top-holder']) {
    const r = ex(slug);
    const served = asServed(r, { example: true });
    assert.doesNotMatch(served.headline, NOW_WORDS, slug);
    assert.match(served.headline, /at the save \(Dec \d+, \d\d:\d\d UTC\)|bought/);
    const meta = crowdMeta(r);
    assert.ok(meta.description.length <= 260, 'a short description');
    assert.match(meta.title, / crowd: Bought With You$/);
    assert.doesNotMatch(meta.description, NOW_WORDS);
  }
  // a result made a minute ago keeps its live headline
  const r = ex('blep');
  const now = r.asOf + 60;
  assert.equal(asServed(r, { now }).headline, r.headline);
  const html = withMeta('<title>x</title><meta property="og:site_name" content="B"><meta property="og:title" content="t"><meta name="description" content="d">', { title: 'A & "B"', description: 'C <D>', url: 'https://e.x/r?a=1&b=2' });
  assert.equal(html, '<title>A &amp; &quot;B&quot;</title><meta property="og:site_name" content="B">\n<meta property="og:url" content="https://e.x/r?a=1&amp;b=2"><meta property="og:title" content="A &amp; &quot;B&quot;"><meta name="description" content="C &lt;D&gt;">');
});

test('the analysis limit says how long to wait; a shared fixed window waits to its end', () => {
  assert.equal(waitWords(30), 'about 1 minute');
  assert.equal(waitWords(25 * 60), 'about 25 minutes');
  assert.equal(waitWords(5 * 3600), 'about 5 hours');
  assert.match(analysisLimitWords('hour', 600), /^Limit of \d+ new analyses per hour reached\. You can start another in about 10 minutes\. Results you already ran stay open\.$/);
  assert.match(analysisLimitWords('all', 120), /The next one opens in about 2 minutes\./);
  const hour = { ms: 3600e3 };
  assert.equal(sharedRetryIn(hour, Date.UTC(2026, 11, 14, 7, 50)), 600);
  assert.equal(sharedRetryIn(hour, Date.UTC(2026, 11, 14, 8, 0)), 3600);
});
