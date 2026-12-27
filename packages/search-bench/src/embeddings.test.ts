import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fuse } from './embeddings.ts';

test('a page that both lists rank well beats one that only one list ranks first', () => {
  assert.deepEqual(fuse([['a', 'b', 'c'], ['d', 'b', 'c']]), ['b', 'c', 'a', 'd']);
});

test('equal scores keep the order of the first list', () => {
  assert.deepEqual(fuse([['a', 'b'], ['b', 'a']]), ['a', 'b']);
});

test('keeps the pages of a list when the other is empty', () => {
  assert.deepEqual(fuse([[], ['a', 'b']]), ['a', 'b']);
});
