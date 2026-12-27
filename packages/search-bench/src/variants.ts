// Smaller indexes for `words+grams`, compared on the XQuAD dev split only.
// CLI: node packages/search-bench/src/variants.ts [--json file]
//
// `delta-coded postings` passed and is now how `toJson` writes the index.
// The variants and the rule were fixed before the first run. A variant replaces `words+grams` only if its mean
// dev top1 (one decimal, percent) and MRR@10 (three decimals) are not lower and its index is 5% smaller or more.
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { buildIndex, search, type Index } from './bm25.ts';
import { LANGUAGES, loadLanguage } from './data.ts';
import { score } from './metrics.ts';
import { GRAM_WEIGHT } from './systems.ts';
import { grams, words } from './tokens.ts';

type Variant = {
  // Only words this long, in letters, give grams to the index.
  minLetters?: number;
  // Grams found in more than this share of the pages are dropped.
  maxShare?: number;
  // Postings of grams without frequencies: a gram is in a page or not.
  presence?: boolean;
  // Page numbers in postings written as differences. Changes the size only.
  delta?: boolean;
};

const VARIANTS: Record<string, Variant> = {
  'words+grams': {},
  'grams of words of 6+ letters': { minLetters: 6 },
  'grams of words of 7+ letters': { minLetters: 7 },
  'no gram in over 50% of pages': { maxShare: 0.5 },
  'no gram in over 20% of pages': { maxShare: 0.2 },
  'gram presence only': { presence: true },
  'delta-coded postings': { delta: true },
};

function build(documents: string[][], { minLetters = 0, maxShare = 1, presence = false }: Variant): Index {
  const gramsOf = (word: string) => ([...word].length >= minLetters ? grams(word) : []);
  const field = buildIndex(documents.map((document) => document.flatMap(gramsOf)), false).words;
  for (const [gram, list] of field.postings) {
    if (list.length / 2 > maxShare * documents.length) field.postings.delete(gram);
    else if (presence) for (let i = 1; i < list.length; i += 2) list[i] = 1;
  }
  return { words: buildIndex(documents, false).words, grams: field };
}

// The index as it would be stored.
function stored(index: Index, { presence, delta }: Variant): string {
  const encode = (list: number[], frequencies: boolean) => {
    const out: number[] = [];
    let previous = 0;
    for (let i = 0; i < list.length; i += 2) {
      out.push(delta ? list[i]! - previous : list[i]!);
      if (frequencies) out.push(list[i + 1]!);
      previous = list[i]!;
    }
    return out;
  };
  const field = ({ postings, ...rest }: Index['words'], frequencies: boolean) =>
    ({ ...rest, postings: new Map([...postings].map(([term, list]) => [term, encode(list, frequencies)])) });
  const whole = { words: field(index.words, true), grams: field(index.grams!, !presence) };
  return JSON.stringify(whole, (_, value) => (value instanceof Map ? Object.fromEntries(value) : value));
}

const { values } = parseArgs({ options: { json: { type: 'string' } } });
const totals = new Map<string, { top1: number; mrr10: number; bytes: number }>();
for (const lang of LANGUAGES) {
  const { pages, questions } = await loadLanguage(lang);
  const chosen = questions.filter((q) => q.split === 'dev');
  const split = words(lang);
  const documents = pages.map((page) => split(`${page.title} ${page.text}`));
  for (const [name, variant] of Object.entries(VARIANTS)) {
    const index = build(documents, variant);
    const ranks = chosen.map(({ question, url }) =>
      search(index, split(question), GRAM_WEIGHT).findIndex((document) => pages[document]!.url === url) + 1);
    const { top1, mrr10 } = score(ranks, ranks.map(() => false));
    const total = totals.get(name) ?? { top1: 0, mrr10: 0, bytes: 0 };
    total.top1 += top1 / LANGUAGES.length;
    total.mrr10 += mrr10 / LANGUAGES.length;
    total.bytes += (Buffer.byteLength(stored(index, variant)) + Buffer.byteLength(JSON.stringify(pages))) / LANGUAGES.length;
    totals.set(name, total);
  }
}
const base = totals.get('words+grams')!;
const rows = [...totals].map(([name, { top1, mrr10, bytes }]) => ({
  name,
  top1: Number((100 * top1).toFixed(1)),
  mrr10: Number(mrr10.toFixed(3)),
  indexMB: Number((bytes / 1e6).toFixed(3)),
  kept: name !== 'words+grams' && bytes <= 0.95 * base.bytes
    && Number((100 * top1).toFixed(1)) >= Number((100 * base.top1).toFixed(1))
    && Number(mrr10.toFixed(3)) >= Number(base.mrr10.toFixed(3)),
}));
console.table(rows);
if (values.json) await writeFile(values.json, `${JSON.stringify({ split: 'dev', node: process.version, rows }, null, 2)}\n`);
