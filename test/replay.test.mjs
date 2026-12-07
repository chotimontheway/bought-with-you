// Crowd replay model (public/replay-model.js, no DOM): where each wallet stands at a moment, the log time scale,
// the price at a moment, and that the end of the replay is exactly the finished result, on the real examples.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { REPLAY_START, exitAt, groupAt, youExitAt, youGroupAt, timeAt, posOf, multipleAt, snapshotAt, exitMoments, timelessCount } from '../public/replay-model.js';

const example = slug => JSON.parse(fs.readFileSync(new URL(`../data/examples/${slug}.json`, import.meta.url), 'utf8')).result;
// the page's grouping (public/crowd.js groupOf), repeated here so the test needs no DOM
const groupOf = w => {
  if (w.fate === 'sold_all' && w.exitSeenPartly) return 'neutral';
  if (w.fate === 'sold_all') { const r = w.result ?? w.exitMultiple; return r != null && r > 1 ? 'ahead' : 'loss'; }
  if (w.fate === 'holding' || w.fate === 'sold_part') return 'holding';
  return 'neutral';
};
const itemsOf = r => r.crowd.wallets.map(w => ({ w, group: groupOf(w), bot: w.botLike }));

test('a seller holds until its last sale, then lands in its final group; other fates never move', () => {
  const minute = 1000;
  const seller = { fate: 'sold_all', endT: minute + 600 };
  assert.equal(exitAt(seller, minute), 600);
  assert.equal(groupAt(seller, 'loss', 599, minute), 'holding');
  assert.equal(groupAt(seller, 'loss', 600, minute), 'loss');
  assert.equal(groupAt(seller, 'ahead', 10, minute), 'holding');
  // unknown moments keep the final group
  assert.equal(exitAt({ fate: 'sold_all', endT: null }, minute), null);
  assert.equal(groupAt({ fate: 'sold_all', endT: null }, 'loss', 5, minute), 'loss');
  assert.equal(exitAt({ fate: 'sold_all', exitSeenPartly: true, endT: minute + 5 }, minute), null);
  for (const g of ['holding', 'neutral']) assert.equal(groupAt({ fate: 'moved' }, g, 5, minute), g);
  // a sale before the minute (wide windows) is already done at the start
  assert.equal(groupAt({ fate: 'sold_all', endT: minute - 20 }, 'ahead', REPLAY_START, minute), 'ahead');
});

test('your own exit counts from your buy, not from the minute', () => {
  const r = { buy: { minute: 1000, t: 1037 }, you: { fate: 'sold_all', minutesToExit: 2 } };
  assert.equal(youExitAt(r), 157);
  assert.equal(youGroupAt(r, 'loss', 156), 'holding');
  assert.equal(youGroupAt(r, 'loss', 157), 'loss');
  assert.equal(youExitAt({ buy: r.buy, you: { fate: 'holding' } }), null);
  assert.equal(youGroupAt({ buy: r.buy, you: { fate: 'holding' } }, 'holding', 1e9), 'holding');
});

test('the slider maps to a log time scale and back', () => {
  const tMax = 30 * 1000;
  assert.equal(timeAt(0, tMax), REPLAY_START);
  assert.equal(timeAt(1, tMax), tMax);
  assert.ok(Math.abs(timeAt(0.5, tMax) - Math.sqrt(REPLAY_START * tMax)) < 1e-6);
  for (const p of [0, 0.1, 0.37, 0.8, 1]) assert.ok(Math.abs(posOf(timeAt(p, tMax), tMax) - p) < 1e-9, String(p));
  assert.equal(timeAt(-3, tMax), REPLAY_START);
  assert.equal(timeAt(7, tMax), tMax);
  assert.equal(posOf(1, tMax), 0);
  assert.equal(posOf(1e12, tMax), 1);
  // a range shorter than the start is a single point
  assert.equal(posOf(20, 10), 1);
});

test('the price at a moment is the last candle at or before it', () => {
  const s = [[100, 1], [160, 0.8], [220, 0.5]];
  assert.equal(multipleAt(s, 99), null);
  assert.equal(multipleAt(s, 100), 1);
  assert.equal(multipleAt(s, 219), 0.8);
  assert.equal(multipleAt(s, 1e9), 0.5);
  assert.equal(multipleAt([], 5), null);
});

test('on every real example the replay starts with fewer sellers and ends at exactly the finished result', () => {
  for (const slug of ['blep', 'pois', 'pmc']) {
    const r = example(slug);
    const items = itemsOf(r);
    const minute = r.buy.minute, tMax = r.asOf - minute;
    for (const showBots of [false, true]) {
      const end = snapshotAt(items, tMax, minute, { showBots });
      const shown = items.filter(i => showBots || !i.bot);
      const want = g => shown.filter(i => i.group === g).length;
      assert.deepEqual(end.counts, { ahead: want('ahead'), loss: want('loss'), holding: want('holding'), neutral: want('neutral') }, slug);
      assert.equal(end.total, shown.length);
      const start = snapshotAt(items, REPLAY_START, minute, { showBots });
      assert.ok(start.sold <= end.sold, slug);
      // nobody leaves the sold groups as time goes on
      let last = -1;
      for (let p = 0; p <= 1.0001; p += 0.05) { const s = snapshotAt(items, timeAt(p, tMax), minute, { showBots }); assert.ok(s.sold >= last, `${slug} at ${p}`); last = s.sold; }
      // every known exit is one mark on the strip, and everything else is counted as having no moment
      const marks = exitMoments(items, minute, { showBots });
      assert.equal(marks.length + timelessCount(items, minute, { showBots }) + want('holding'), shown.length, slug);
      assert.ok(marks.every((m, i) => i === 0 || marks[i - 1].t <= m.t));
    }
  }
});

test('Blep: the crowd sold fast, as the result says (half the sellers out by the median time)', () => {
  const r = example('blep');
  const items = itemsOf(r);
  const medSec = r.crowd.medianMinutesToExit * 60;
  const end = snapshotAt(items, r.asOf - r.buy.minute, r.buy.minute);
  const atMedian = snapshotAt(items, medSec + 60, r.buy.minute);
  // exits are timed from each wallet's own first buy, which is inside the minute, so a minute of slack
  assert.ok(atMedian.sold >= Math.floor((r.crowd.medianSellers ?? r.crowd.soldAll) / 2), `${atMedian.sold} sold by the median`);
  assert.ok(atMedian.sold < end.sold);
});
