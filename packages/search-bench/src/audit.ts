// Checks that the comparison with AI Connect does not come from how it is run. XQuAD test split, no choice is
// made from it. CLI: node packages/search-bench/src/audit.ts [--json file]
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { loadSiteIndex } from './aiconnect.ts';
import { LANGUAGES, loadLanguage, type Page } from './data.ts';
import { bootstrap, score } from './metrics.ts';
import { createSystem, GRAM_WEIGHT, own } from './systems.ts';

type Passages = { passagesOf(page: Page): Page[] };

const { values } = parseArgs({ options: { json: { type: 'string' } } });
const module = await loadSiteIndex('pr1154');
const { passagesOf } = module as typeof module & Passages;
const ranks: Record<string, number[]> = {};
const empty: Record<string, boolean[]> = {};
const articles: number[] = [];
let longQuestions = 0;
let longPages = 0;
for (const lang of LANGUAGES) {
  const { pages, questions } = await loadLanguage(lang);
  const chosen = questions.filter((q) => q.split === 'test');
  const index = module.buildIndex(pages);
  // The MCP tool of AI Connect returns at most 8 passages, 5 by default; the benchmark asks for 40.
  const limited = (limit: number) => (query: string) =>
    [...new Set(module.searchIndex(index, query, limit).map((hit) => hit.url))];
  // `words+grams` over the passages AI Connect cuts, so that both rank the same pieces of text.
  const passages = own(pages.flatMap(passagesOf), lang, GRAM_WEIGHT);
  const systems: Record<string, (query: string) => string[]> = {
    'pr1154, limit 40': limited(40),
    'pr1154, limit 8': limited(8),
    'pr1154, limit 5': limited(5),
    'words+grams': (await createSystem('words+grams', pages, lang)).search,
    'words+grams on passages': (query) => [...new Set(passages.search(query))],
  };
  for (const [name, search] of Object.entries(systems)) {
    for (const { question, url } of chosen) {
      const found = search(question);
      (ranks[name] ??= []).push(found.indexOf(url) + 1);
      (empty[name] ??= []).push(found.length === 0);
    }
  }
  articles.push(...chosen.map((q) => q.article));
  longQuestions += chosen.filter((q) => q.question.length > 200).length;
  longPages += pages.filter((page) => passagesOf(page).length > 1).length;
}
const systems = Object.fromEntries(Object.keys(ranks).map((name) => [name, score(ranks[name]!, empty[name]!)]));
const difference = bootstrap(ranks['words+grams on passages']!, ranks['pr1154, limit 40']!, articles);
const report = {
  split: 'test', node: process.version, systems, onPassagesMinusPr1154: difference,
  questionsOver200Characters: longQuestions, pagesCutIntoPassages: longPages, pages: LANGUAGES.length * 240,
};
console.log(report);
if (values.json) await writeFile(values.json, `${JSON.stringify(report, null, 2)}\n`);
