import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootstrap, score } from './metrics.ts';

test('scores computed by hand', () => {
  const scores = score([1, 2, 0, 11], [false, false, true, false]);
  assert.deepEqual(scores, { top1: 0.25, top5: 0.5, mrr10: 0.375, empty: 0.25 });
});

test('bootstrap of the top1 difference', () => {
  // a is right and b is wrong on every question: every resample gives 1.
  assert.deepEqual(bootstrap([1, 1, 1], [2, 0, 3], [0, 1, 1]), { difference: 1, low: 1, high: 1 });
  const mixed = bootstrap([1, 1, 2, 2], [2, 2, 2, 2], [0, 0, 1, 1]);
  assert.deepEqual(mixed, { difference: 0.5, low: 0, high: 1 });
  assert.deepEqual(bootstrap([1, 1, 2, 2], [2, 2, 2, 2], [0, 0, 1, 1]), mixed);
});

test('weights let two groups of unequal size count the same', () => {
  // Three questions where a wins and one where it loses, the three weighing 1/3 each: the difference is 0.
  assert.equal(bootstrap([1, 1, 1, 2], [2, 2, 2, 1], [0, 1, 2, 3], [1 / 3, 1 / 3, 1 / 3, 1]).difference, 0);
});
