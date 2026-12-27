import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildIndex, fromJson, toJson, search } from './bm25.ts';
import { words } from './tokens.ts';

const split = words('en');
const pages = [
  'Opening hours and the address of the shop.',
  'Shipping costs: shipping is free above fifty euros.',
  'Returns are accepted. Shipping of a return is paid by the buyer within thirty days of delivery.',
].map(split);

test('ranks the page that is about the query first', () => {
  assert.deepEqual(search(buildIndex(pages, false), split('shipping costs'), 0), [1, 2]);
});

test('grams find a form that the words miss', () => {
  const index = buildIndex(pages, true);
  assert.deepEqual(search(index, split('deliveries'), 0), []);
  assert.deepEqual(search(index, split('deliveries'), 0.25), [2]);
});

test('an index read back from its JSON ranks the same', () => {
  const index = buildIndex([['refunds', 'policy'], ['delivery'], ['refund', 'delivery']], true);
  assert.deepEqual(fromJson(toJson(index)), index);
});
