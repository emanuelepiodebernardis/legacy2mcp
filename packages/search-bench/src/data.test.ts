import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asLanguage, parseXquad } from './data.ts';

const article = (name: string) => ({
  paragraphs: [1, 2].map((n) => ({ context: `${name} ${n}`, qas: [{ id: `${name}${n}`, question: '?' }] })),
});

test('no article has questions on both sides of the split, and all pages are kept', () => {
  const { pages, questions } = parseXquad({ data: ['a', 'b', 'c'].map(article) });
  assert.equal(pages.length, 6);
  const side = (split: string) => new Set(questions.filter((q) => q.split === split).map((q) => q.article));
  assert.deepEqual([...side('dev')], [0, 2]);
  assert.deepEqual([...side('test')], [1]);
});

test('unknown languages are refused', () => {
  assert.throws(() => asLanguage('../en'), /Unknown language/);
});
