// Live review fixes (Dec 14): notes on saved results are said as of the time they were read, and the share card
// keeps every crowd cluster clear of its group name.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.BWY_NO_DOTENV = '1';
const root = fileURLToPath(new URL('..', import.meta.url));
const { asServed, savedNote } = await import('../src/server.mjs');
const { cardSvg, CLUSTER_DY } = await import('../src/card.mjs');
const example = slug => JSON.parse(fs.readFileSync(path.join(root, 'data', 'examples', slug + '.json'), 'utf8')).result;

test('notes written in the present tense are said as of the read on a saved result', () => {
  assert.equal(savedNote('1 seller holds nothing now, but we saw only part of its sales: counted as sold, and left out of the median time and median result.'),
    '1 seller held nothing when this was read, but we saw only part of its sales: counted as sold, and left out of the median time and median result.');
  assert.equal(savedNote('3 sellers hold nothing now, but we saw only part of their sales.'), '3 sellers held nothing when this was read, but we saw only part of their sales.');
  assert.equal(savedNote('2 bags still held by crowd wallets are valued with a rough pool estimate, not a Jupiter quote.'),
    '2 bags held by crowd wallets when this was read are valued with a rough pool estimate, not a Jupiter quote.');
  assert.equal(savedNote("4 smaller bags still held by crowd wallets are estimated at the same ratio to today's price as the live Jupiter quotes for the bigger bags (91.0%), not quoted one by one."),
    '4 smaller bags held by crowd wallets when this was read are estimated at the same ratio to the token price then as the live Jupiter quotes for the bigger bags (91.0%), not quoted one by one.');
  // a note with no tense in it stays as it is
  const plain = 'We followed 60 of 125 wallets, picked at random so the mix is fair.';
  assert.equal(savedNote(plain), plain);

  // the Pois example (a saved snapshot) no longer says a saved balance as current
  const pois = example('pois');
  assert.ok(pois.notes.some(n => /holds nothing now/.test(n)), 'the snapshot has the old wording');
  const served = asServed(pois, { example: true });
  assert.ok(served.notes.some(n => /^1 seller held nothing when this was read, but/.test(n)));
  for (const n of served.notes) assert.doesNotMatch(n, /\bnow\b|today/);
  // the snapshot itself is never changed
  assert.ok(pois.notes.some(n => /holds nothing now/.test(n)));
});

// every crowd dot on the card, with the slot (row) it belongs to
function clusters(svg) {
  const out = [];
  for (const m of svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"([^>]*)\/>/g)) {
    const [x, y, r] = [+m[1], +m[2], +m[3]];
    if (x < 690) continue;
    const slotY = y < 338 ? 238 : 438;
    const stroke = /stroke-width="([\d.]+)"/.exec(m[4]);
    out.push({ x, y, r: r + (stroke ? +stroke[1] / 2 : 0), slotY });
  }
  return out;
}

test('the share card keeps every crowd cluster at least 8 px under its group name', () => {
  const people = (n, fate, result) => Array.from({ length: n }, () => ({ fate, result, exitMultiple: result }));
  const synthetic = (wallets, you) => ({ id: 'f'.repeat(20), asOf: 1796661986, wallet: you ? 'W' : null, token: { symbol: 'TEST' }, window: { seconds: 60 }, crowd: { size: wallets.length, people: wallets.length, soldAll: wallets.filter(w => w.fate === 'sold_all').length, wallets }, you });
  const cases = [
    ...['blep', 'pmc', 'pois', 'pois-top-holder'].filter(s => fs.existsSync(path.join(root, 'data', 'examples', s + '.json'))).map(example),
    // a crowd cap of 60 all in one group, with You in that group too
    synthetic(people(60, 'sold_all', 0.5), { fate: 'sold_all', result: 0.4 }),
    synthetic([...people(30, 'sold_all', 2), ...people(30, 'holding', null)], { fate: 'holding' }),
    synthetic(people(5, 'sold_all', 0.5), null),
  ];
  for (const r of cases) {
    const dots = clusters(cardSvg(r));
    assert.ok(dots.length > 0);
    for (const d of dots) {
      // the group name is drawn centred on slotY - 62 at 16 px: its text ends about 8 px below that
      const labelBottom = d.slotY - 62 + 8;
      assert.ok(d.y - d.r >= labelBottom + 8, `a dot at ${d.y} (radius ${d.r}) is within 8 px of the name above it (ends at ${labelBottom})`);
      // and it stays inside the crowd panel (110 to 530)
      assert.ok(d.y + d.r <= 530 && d.y - d.r >= 110);
    }
  }
  assert.ok(CLUSTER_DY > 0);
});
