// XQuAD (https://github.com/google-deepmind/xquad, CC-BY-SA-4.0): downloaded into <repo>/.cache, never committed.
import { download } from './download.ts';

export const LANGUAGES = ['ar', 'de', 'el', 'en', 'es', 'hi', 'ro', 'ru', 'th', 'tr', 'vi', 'zh'] as const;
export type Language = (typeof LANGUAGES)[number];
export type Split = 'dev' | 'test';
export type Page = { url: string; title: string; text: string };
export type Question = { id: string; question: string; url: string; split: Split; article: number };

type Xquad = { data: { paragraphs: { context: string; qas: { id: string; question: string }[] }[] }[] };

const CACHE = new URL('../../../.cache/xquad/', import.meta.url);

const XQUAD_COMMIT = '7d30520c717524000f0d9d2f9c10a069acd9d285';
const SHA256: Record<Language, string> = {
  ar: 'abdabd7afed5c635d99cca0f3f0d0c9d9ed0bc77451e963c2e4e0638c29e486d',
  de: '990b5d746746ed65ed4702ea5f35f99ffa4e2f1c390c07d003642acd937916f9',
  el: '821cf0f88e73fa258fd2f548b19b6ec39f7025059e16f6f9fc8cd797c9c3663e',
  en: 'e4c57d1c9143aaa1c5d265ba5987a65f4e69528d2a98f29d6e75019b10344f29',
  es: 'dcbae93ec3a9f4b9e78fd834a171d6f96c1a875e10e15b7530b7e4ef4971e37e',
  hi: 'df2cce3532b37e9beb8979704b5c9a4bf874358f105395a298b89427b43b9d24',
  ro: '94f8d54e93ad2b7dd2e76dd921a666b5b8eff2d4379df9f179c42b445f09643f',
  ru: '208d5b1aa154c52b1b5c5eda16281e455e8fd198cdb9af3f469f0d6037d973bf',
  th: '5cdda11d0e1e075f7872abf4e6ae830388ce7f617964d542308e9ae4257e0f43',
  tr: '92179a564774b7696100d144c1e10870d0a966b6fccbdd254a65b9d2ab1971cc',
  vi: 'f619a1eb11fb42d3ab0834259e488a65f585447ef6154437bfb7199d85161a04',
  zh: '691d0b3359bc6b8faa8de931dfdfe21d50a65861ae348e32a0d1a0190b0c8835',
};

export function asLanguage(value: string): Language {
  const lang = LANGUAGES.find((l) => l === value);
  if (!lang) throw new Error(`Unknown language "${value}". Use one of: ${LANGUAGES.join(', ')}`);
  return lang;
}

// Every paragraph is a page. The split is by article, so no article has questions on both sides.
// Article titles are left out: XQuAD keeps them in English in every language.
export function parseXquad({ data }: Xquad): { pages: Page[]; questions: Question[] } {
  const pages: Page[] = [];
  const questions: Question[] = [];
  data.forEach(({ paragraphs }, article) => {
    const split: Split = article % 2 === 0 ? 'dev' : 'test';
    for (const { context, qas } of paragraphs) {
      const url = `/p/${pages.length}`;
      pages.push({ url, title: '', text: context });
      for (const { id, question } of qas) questions.push({ id, question, url, split, article });
    }
  });
  return { pages, questions };
}

export async function loadLanguage(value: string): Promise<{ pages: Page[]; questions: Question[] }> {
  const lang = asLanguage(value);
  const address = `https://raw.githubusercontent.com/google-deepmind/xquad/${XQUAD_COMMIT}/xquad.${lang}.json`;
  const bytes = await download(address, SHA256[lang], new URL(`xquad.${lang}.json`, CACHE));
  return parseXquad(JSON.parse(bytes.toString('utf8')) as Xquad);
}
