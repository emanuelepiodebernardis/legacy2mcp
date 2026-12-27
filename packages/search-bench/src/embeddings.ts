// The `embeddings` and `hybrid` systems. Their package brings about 479 MB, so it is not a dependency: install it by hand.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import type { Page } from './data.ts';
import { own, GRAM_WEIGHT } from './systems.ts';
import type { Run } from './worker.ts';

// ONNX weights of intfloat/multilingual-e5-small, which is MIT.
const PACKAGE: string = '@huggingface/transformers';
export const MODEL = { repo: 'Xenova/multilingual-e5-small', revision: '761b726dd34fb83930e26aab4e9ac3899aa1fa78', dtype: 'q8' } as const;
export const RRF_K = 60;
const THREADS = 4;
const BATCH = 16;

const CACHE = new URL(`../../../.cache/embeddings/${MODEL.revision}/`, import.meta.url);

// Reciprocal rank fusion. Equal scores keep the order of the first list that has them.
export function fuse(lists: string[][], k = RRF_K): string[] {
  const scores = new Map<string, number>();
  for (const list of lists) list.forEach((url, i) => scores.set(url, (scores.get(url) ?? 0) + 1 / (k + i + 1)));
  return [...scores].sort((a, b) => b[1] - a[1]).map(([url]) => url);
}

type Vectors = { pages: number[][]; queries: number[][]; pageSeconds: number; queryMs: number };

let loading: Promise<(texts: string[]) => Promise<number[][]>> | undefined;

async function load() {
  const { pipeline } = await import(PACKAGE).catch(() => {
    throw new Error(`--embeddings needs: npm install --no-save ${PACKAGE}@4.3.2`);
  });
  const extract = await pipeline('feature-extraction', MODEL.repo, {
    revision: MODEL.revision,
    dtype: MODEL.dtype,
    cache_dir: fileURLToPath(new URL('../../../.cache/models/', import.meta.url)),
    session_options: { intraOpNumThreads: THREADS, interOpNumThreads: 1 },
  });
  return async (texts: string[]) => (await extract(texts, { pooling: 'mean', normalize: true })).tolist() as number[][];
}

// Pages are embedded in batches. Queries are embedded one at a time, as a site receives them: the output of the
// quantised model changes slightly with the batch, and this also gives the time per query.
async function vectors(lang: string, split: string, pages: Page[], queries: string[]): Promise<Vectors> {
  const file = new URL(`${lang}.${split}.json`, CACHE);
  const cached = await readFile(file, 'utf8').then((json) => JSON.parse(json) as Vectors, () => null);
  if (cached?.pages.length === pages.length && cached.queries.length === queries.length) return cached;
  const embed = await (loading ??= load());
  const result: Vectors = { pages: [], queries: [], pageSeconds: 0, queryMs: 0 };
  let start = performance.now();
  for (let i = 0; i < pages.length; i += BATCH) {
    result.pages.push(...await embed(pages.slice(i, i + BATCH).map((page) => `passage: ${page.text}`)));
    console.error(`${lang}: pages ${result.pages.length}/${pages.length}`);
  }
  result.pageSeconds = (performance.now() - start) / 1000;
  start = performance.now();
  for (const query of queries) {
    result.queries.push(...await embed([`query: ${query}`]));
    if (result.queries.length % 100 === 0) console.error(`${lang}: queries ${result.queries.length}/${queries.length}`);
  }
  result.queryMs = (performance.now() - start) / queries.length;
  await mkdir(CACHE, { recursive: true });
  const partial = new URL(`${lang}.${split}.json.${process.pid}`, CACHE);
  await writeFile(partial, JSON.stringify(result));
  await rename(partial, file);
  return result;
}

// The vectors are normalised, so the dot product is the cosine.
const cosine = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i]!, 0);

export async function embeddingRuns(lang: string, split: string, pages: Page[], chosen: { question: string; url: string }[]) {
  const stored = await vectors(lang, split, pages, chosen.map((q) => q.question));
  const lexical = own(pages, lang, GRAM_WEIGHT);
  const bytes = Buffer.byteLength(JSON.stringify(stored.pages));
  const run = (name: string, size: number): Run => ({ name, ranks: [], empty: [], bytes: size });
  const dense = run('embeddings', bytes + Buffer.byteLength(JSON.stringify(pages)));
  const hybrid = run('hybrid', bytes + lexical.bytes);
  let lexicalMs = 0;
  let cosineMs = 0;
  chosen.forEach(({ question, url }, i) => {
    let start = performance.now();
    const words = lexical.search(question);
    lexicalMs += performance.now() - start;
    start = performance.now();
    const scores = stored.pages.map((page) => cosine(stored.queries[i]!, page));
    const near = pages.map((_, p) => p).sort((a, b) => scores[b]! - scores[a]!).map((p) => pages[p]!.url);
    cosineMs += performance.now() - start;
    for (const [target, found] of [[dense, near], [hybrid, fuse([words, near])]] as const) {
      target.ranks.push(found.indexOf(url) + 1);
      target.empty.push(found.length === 0);
    }
  });
  const timing = {
    'words+grams': lexicalMs / chosen.length,
    embeddings: stored.queryMs + cosineMs / chosen.length,
    pageSeconds: stored.pageSeconds,
  };
  return { runs: [dense, hybrid], timing };
}
