// The compared systems. Each one indexes all pages and answers a query with page addresses, best first.
import MiniSearch from 'minisearch';
import { loadSiteIndex, type SiteIndexModule } from './aiconnect.ts';
import { buildIndex, search, toJson } from './bm25.ts';
import type { Page } from './data.ts';
import { words } from './tokens.ts';

// Chosen on the dev split (`--tune`, mean top1 over the 12 languages), never on the test split.
// 0.25 and 0.5 tie there; the smaller one is kept.
export const GRAM_WEIGHT = 0.25;
export const WEIGHTS = [0, 0.1, 0.25, 0.5, 1];

export const SYSTEMS = ['aiconnect-main', 'aiconnect-pr1154', 'minisearch', 'words', 'words+grams'] as const;
export type SystemName = (typeof SYSTEMS)[number];
// bytes: size of the index as JSON, page texts included, so that all systems can return them.
export type System = { search(query: string): string[]; bytes: number };

const size = (...json: string[]) => json.reduce((sum, part) => sum + Buffer.byteLength(part), 0);

function aiconnect(module: SiteIndexModule, pages: Page[]): System {
  const index = module.buildIndex(pages);
  return {
    // The index ranks passages: up to 40 of them, then one entry per page.
    search: (query) => [...new Set(module.searchIndex(index, query, 40).map((hit) => hit.url))],
    bytes: size(JSON.stringify(index)),
  };
}

function minisearch(pages: Page[]): System {
  const index = new MiniSearch<Page>({ idField: 'url', fields: ['title', 'text'] });
  index.addAll(pages);
  return {
    search: (query) => index.search(query).map((hit) => hit.id as string),
    bytes: size(JSON.stringify(index), JSON.stringify(pages)),
  };
}

export function own(pages: Page[], lang: string, gramWeight: number): System {
  const split = words(lang);
  const index = buildIndex(pages.map((page) => split(`${page.title} ${page.text}`)), gramWeight > 0);
  return {
    search: (query) => search(index, split(query), gramWeight).map((document) => pages[document]!.url),
    bytes: size(toJson(index), JSON.stringify(pages)),
  };
}

export async function createSystem(name: SystemName, pages: Page[], lang: string): Promise<System> {
  if (name === 'aiconnect-main') return aiconnect(await loadSiteIndex('main'), pages);
  if (name === 'aiconnect-pr1154') return aiconnect(await loadSiteIndex('pr1154'), pages);
  if (name === 'minisearch') return minisearch(pages);
  return own(pages, lang, name === 'words' ? 0 : GRAM_WEIGHT);
}
