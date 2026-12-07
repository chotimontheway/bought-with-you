// "Who bought the top": the peak candle among candles that traded, inside a time range, earliest on a tie.
import test from 'node:test';
import assert from 'node:assert/strict';
import { peakCandle } from '../src/moments.mjs';

test('the highest high among candles with trades, inside the range, earliest on a tie', () => {
  const c = [
    [300, 1, 5, 1, 4, 10],
    [240, 1, 9, 1, 8, 0], // no trades: an empty interval carries no price of its own
    [180, 1, 7, 1, 6, 3],
    [120, 1, 7, 1, 2, 4],
    [60, 1, 99, 1, 9, 5],
  ];
  assert.deepEqual(peakCandle(c, { from: 100 }), [120, 1, 7, 1, 2, 4]);
  assert.deepEqual(peakCandle(c), [60, 1, 99, 1, 9, 5]);
  assert.deepEqual(peakCandle(c, { from: 100, to: 170 }), [120, 1, 7, 1, 2, 4]);
  assert.equal(peakCandle(c, { from: 1000 }), null);
  assert.equal(peakCandle([]), null);
  assert.equal(peakCandle([[1, 2, 3]]), null, 'short rows are ignored');
  // numbers given as strings are read as numbers
  assert.deepEqual(peakCandle([['10', '1', '2', '1', '2', '7']]), [10, 1, 2, 1, 2, 7]);
});
