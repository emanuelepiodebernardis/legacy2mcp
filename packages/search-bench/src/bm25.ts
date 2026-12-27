// BM25 over two fields, words and grams: score = words + gramWeight * grams.
import { grams } from './tokens.ts';

const K1 = 1.2;
const B = 0.75;

// Postings are flat [document, frequency, document, frequency, ...] lists.
type Field = { lengths: number[]; average: number; postings: Map<string, number[]> };
export type Index = { words: Field; grams: Field | null };

function field(documents: string[][]): Field {
  const postings = new Map<string, number[]>();
  documents.forEach((terms, document) => {
    const counts = new Map<string, number>();
    for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
    for (const [term, count] of counts) {
      let list = postings.get(term);
      if (!list) postings.set(term, list = []);
      list.push(document, count);
    }
  });
  const lengths = documents.map((terms) => terms.length);
  const average = lengths.reduce((sum, length) => sum + length, 0) / (lengths.length || 1);
  return { lengths, average, postings };
}

export function buildIndex(documents: string[][], withGrams: boolean): Index {
  return { words: field(documents), grams: withGrams ? field(documents.map((words) => words.flatMap(grams))) : null };
}

function add(scores: Map<number, number>, { lengths, average, postings }: Field, terms: string[], weight: number) {
  for (const term of new Set(terms)) {
    const list = postings.get(term);
    if (!list) continue;
    const holders = list.length / 2;
    const idf = Math.log(1 + (lengths.length - holders + 0.5) / (holders + 0.5));
    for (let i = 0; i < list.length; i += 2) {
      const document = list[i]!;
      const frequency = list[i + 1]!;
      const norm = frequency + K1 * (1 - B + B * (lengths[document]! / average));
      scores.set(document, (scores.get(document) ?? 0) + weight * idf * ((frequency * (K1 + 1)) / norm));
    }
  }
}

// Documents that match, best first; equal scores keep the document order.
export function search(index: Index, queryWords: string[], gramWeight: number): number[] {
  const scores = new Map<number, number>();
  add(scores, index.words, queryWords, 1);
  if (index.grams && gramWeight > 0) add(scores, index.grams, queryWords.flatMap(grams), gramWeight);
  return [...scores].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([document]) => document);
}

// In the stored index the document numbers of a posting list are written as differences from the one before,
// which makes them shorter. `sign` is -1 to write them and 1 to read them back.
function shift(list: number[], sign: 1 | -1): number[] {
  let previous = 0;
  return list.map((value, i) => {
    if (i % 2) return value;
    const out = value + sign * previous;
    previous = sign === 1 ? out : value;
    return out;
  });
}

const map = ({ lengths, average, postings }: Field, sign: 1 | -1) =>
  ({ lengths, average, postings: [...postings].map(([term, list]) => [term, shift(list, sign)] as const) });

export function toJson({ words, grams }: Index): string {
  const stored = (field: Field) => {
    const { postings, ...rest } = map(field, -1);
    return { ...rest, postings: Object.fromEntries(postings) };
  };
  return JSON.stringify({ words: stored(words), grams: grams && stored(grams) });
}

export function fromJson(json: string): Index {
  type Stored = Omit<Field, 'postings'> & { postings: Record<string, number[]> };
  const { words, grams } = JSON.parse(json) as { words: Stored; grams: Stored | null };
  const read = (field: Stored): Field => {
    const { postings, ...rest } = map({ ...field, postings: new Map(Object.entries(field.postings)) }, 1);
    return { ...rest, postings: new Map(postings) };
  };
  return { words: read(words), grams: grams && read(grams) };
}
