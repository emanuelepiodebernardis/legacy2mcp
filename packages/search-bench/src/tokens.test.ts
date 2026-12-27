import assert from 'node:assert/strict';
import { test } from 'node:test';
import { grams, words } from './tokens.ts';

test('a Chinese sentence is split into words and bigrams', () => {
  const tokens = words('zh')('我们的商店星期一开门。');
  assert.ok(tokens.length > 3);
  assert.ok(tokens.includes('商店'));
  assert.ok(!tokens.includes('我们的商店星期一开门'));
});

test('inflected German and Russian forms share grams', () => {
  const shared = (lang: string, a: string, b: string) => {
    const [first, second] = [a, b].map((text) => words(lang)(text).flatMap(grams));
    return first!.filter((gram) => second!.includes(gram));
  };
  assert.ok(shared('de', 'Bibliothek', 'Bibliotheken').length > 0);
  assert.ok(shared('ru', 'доставка', 'доставки').length > 0);
});

test('short words have no grams', () => {
  assert.deepEqual(grams('shop'), []);
  assert.deepEqual(grams('shops'), ['shop', 'hops']);
});
