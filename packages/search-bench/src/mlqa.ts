// MLQA (https://github.com/facebookresearch/MLQA, CC-BY-SA 3.0): Wikipedia paragraphs in 7 languages with
// questions written in English and translated by people. Downloaded into <repo>/.cache, never committed.
import { inflateRawSync } from 'node:zlib';
import type { Page, Question } from './data.ts';
import { download } from './download.ts';

export const MLQA_LANGUAGES = ['ar', 'de', 'en', 'es', 'hi', 'vi', 'zh'] as const;
const ADDRESS = 'https://dl.fbaipublicfiles.com/MLQA/MLQA_V1.zip';
const SHA256 = '246e8089933d13007fe80684d5c5c0713d6834cf8b3b4a0ec7c66f0a0d2baac8';
const FILE = new URL('../../../.cache/mlqa/MLQA_V1.zip', import.meta.url);

export type Article = { title: string; paragraphs: { context: string; qas: { id: string; question: string }[] }[] };

export const downloadMlqa = () => download(ADDRESS, SHA256, FILE);

// One entry of a zip file, found through the central directory. Enough for this archive: no zip64.
export function unzipEntry(zip: Buffer, name: string): Buffer {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('Not a zip file');
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const [method, size, nameLength] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28)];
    const local = zip.readUInt32LE(at + 42);
    if (zip.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      return method === 0 ? data : inflateRawSync(data);
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error(`No ${name} in the zip file`);
}

// Translations of a question share its id. Articles that share a question are about one topic, so they get one
// cluster number: the bootstrap then keeps them together across languages.
export function topics(files: Article[][]): number[][] {
  const parent: number[] = [];
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  const byQuestion = new Map<string, number>();
  const nodes = files.map((articles) => articles.map(({ paragraphs }) => {
    const node = parent.push(parent.length) - 1;
    for (const { qas } of paragraphs) {
      for (const { id } of qas) {
        const other = byQuestion.get(id);
        if (other === undefined) byQuestion.set(id, node);
        else parent[root(node)] = root(other);
      }
    }
    return node;
  }));
  return nodes.map((list) => list.map(root));
}

// Every paragraph is a page, as for XQuAD. Titles are empty unless asked for.
export async function loadMlqa(lang: string, titles: boolean): Promise<{ pages: Page[]; questions: Question[] }> {
  const index = MLQA_LANGUAGES.findIndex((l) => l === lang);
  if (index < 0) throw new Error(`MLQA has no "${lang}". Use one of: ${MLQA_LANGUAGES.join(', ')}`);
  const zip = await downloadMlqa();
  const files = MLQA_LANGUAGES.map((l) => (JSON.parse(
    unzipEntry(zip, `MLQA_V1/test/test-context-${l}-question-${l}.json`).toString('utf8')) as { data: Article[] }).data);
  const clusters = topics(files)[index]!;
  const pages: Page[] = [];
  const questions: Question[] = [];
  files[index]!.forEach(({ title, paragraphs }, article) => {
    for (const { context, qas } of paragraphs) {
      const url = `/p/${pages.length}`;
      pages.push({ url, title: titles ? title : '', text: context });
      for (const { id, question } of qas) {
        questions.push({ id, question, url, split: 'test', article: clusters[article]! });
      }
    }
  });
  return { pages, questions };
}
