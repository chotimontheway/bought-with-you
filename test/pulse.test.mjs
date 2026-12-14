// Crowd check-in: how a balance now compares with a saved bag, the counts (bots apart), the order of the changed
// wallets, your own balance, and the sentence on the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { changeOf, yourChange, summarizePulse, KEPT, GONE } from '../src/pulse.mjs';
import { pulseSentence } from '../public/pulse.js';

const A = 'J3ud5kYvukQw58htvCPr7Mg3Y4jQ3gNUqiLpxDjZP3ZK';
const B = 'GgbCFRHHAPv5i1fqt1D1buf8FPNA31oKrkZvXDyZymsT';
const C = 'C8Han9VnbNGdx5sLeJKecsq44Be6juDcFUwWXoNpuYhU';
const D = 'Fzdj34SxKNELhVjUHFkzGMKxnb28rx4ZALEvVAoZ99eT';
const E = 'HeBPpgzm2WwWoHhD57wDafcoRYJjKUTVzHaZtWcpRUUX';

test('a holder kept, trimmed or left its bag; a seller is back in or out; no balance is unknown', () => {
  const holder = { fate: 'holding', left: 1000 };
  assert.equal(changeOf(holder, 1000), 'kept');
  assert.equal(changeOf(holder, 1000 * KEPT), 'kept');
  assert.equal(changeOf(holder, 5000), 'kept', 'more than the bag is still the bag kept');
  assert.equal(changeOf(holder, 979), 'part');
  assert.equal(changeOf(holder, 21), 'part');
  assert.equal(changeOf(holder, 1000 * GONE), 'gone');
  assert.equal(changeOf(holder, 0), 'gone');
  assert.equal(changeOf({ fate: 'sold_part', left: 10 }, 10), 'kept');
  assert.equal(changeOf({ fate: 'sold_all', left: 0 }, 0), 'out');
  assert.equal(changeOf({ fate: 'sold_all', left: 0 }, 3), 'back');
  assert.equal(changeOf({ fate: 'moved', left: 0 }, 3), 'back');
  assert.equal(changeOf(holder, null), 'unknown');
  assert.equal(changeOf(holder, NaN), 'unknown');
  assert.equal(changeOf({ fate: 'unknown', left: 0 }, 5), 'unknown');
});

test('your balance against the one read at the save', () => {
  assert.equal(yourChange(100, 100), 'same');
  assert.equal(yourChange(100, 99), 'same');
  assert.equal(yourChange(100, 50), 'less');
  assert.equal(yourChange(100, 1), 'gone');
  assert.equal(yourChange(100, 150), 'more');
  assert.equal(yourChange(0, 0), 'none');
  assert.equal(yourChange(0, 4), 'more');
  assert.equal(yourChange(null, 4), 'unknown');
  assert.equal(yourChange(4, null), 'unknown');
});

test('counts keep bots apart and list the biggest changes first, with full addresses', () => {
  const wallets = [
    { address: A, fate: 'holding', left: 500 },
    { address: B, fate: 'holding', left: 9000 },
    { address: C, fate: 'sold_all', left: 0 },
    { address: D, fate: 'holding', left: 100, botLike: true },
    { address: E, fate: 'sold_part', left: 300 },
  ];
  const now = new Map([[A, 0], [B, 4000], [C, 77], [D, 0]]);
  const s = summarizePulse(wallets, now);
  assert.deepEqual(s.people, { kept: 0, part: 1, gone: 1, back: 1, out: 0, unknown: 1 });
  assert.deepEqual(s.bots, { kept: 0, part: 0, gone: 1, back: 0, out: 0, unknown: 0 });
  assert.equal(s.holdersThen, 3);
  assert.equal(s.botHoldersThen, 1);
  // people first by kind (left, trimmed, back in), bots after people of the same kind
  assert.deepEqual(s.changed.map(x => [x.address, x.change, x.botLike]), [[A, 'gone', false], [D, 'gone', true], [B, 'part', false], [C, 'back', false]]);
  for (const x of s.changed) assert.match(x.address, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.equal(s.changed.find(x => x.address === B).now, 4000);
});

test('the check-in sentence reads as plain words for every case', () => {
  const base = { people: { kept: 0, part: 0, gone: 0, back: 0, out: 0, unknown: 0 }, price: { changeSinceSaved: 1.0004 } };
  const say = (holdersThen, people, ch = 1.0004) => pulseSentence({ ...base, holdersThen, people: { ...base.people, ...people }, price: { changeSinceSaved: ch } }, 'Blep');
  assert.equal(say(2, { kept: 2 }), 'Both people still holding at the save kept their bag. The price is about where it was.');
  assert.equal(say(2, { gone: 2 }), 'Both people still holding at the save hold none now. The price is about where it was.');
  assert.equal(say(3, { kept: 3 }), 'All 3 people still holding at the save kept their bag. The price is about where it was.');
  assert.equal(say(1, { kept: 1 }, 1.5), 'The 1 person still holding at the save kept the bag. The price is up 50% since then.');
  assert.equal(say(3, { gone: 3 }, 0.25), 'All 3 people still holding at the save hold none now. The price is down 75% since then.');
  assert.equal(say(5, { kept: 3, part: 1, gone: 1, back: 2 }), 'Of the 5 people still holding at the save, 3 kept the bag, 1 sold or moved part and 1 holds none now. 2 people who had sold or moved the bag hold Blep again. The price is about where it was.');
  assert.equal(say(4, { kept: 2, unknown: 2 }), 'Of the 4 people still holding at the save, 2 kept the bag and 2 could not be read. The price is about where it was.');
  assert.equal(say(0, { back: 1 }, null), 'Nobody we followed was still holding at the save. 1 person who had sold or moved the bag holds Blep again.');
  for (const t of [say(5, { kept: 3, part: 1, gone: 1 }), say(0, {})]) assert.doesNotMatch(t, new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]|-{2}`));
});
