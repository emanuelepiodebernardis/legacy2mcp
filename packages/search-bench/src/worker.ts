// One language in its own process: prints the ranks of every system, or of every gram weight, as JSON.
import { loadLanguage } from './data.ts';
import { loadMlqa } from './mlqa.ts';
import { createSystem, own, SYSTEMS, WEIGHTS, type System } from './systems.ts';

export type Run = { name: string; ranks: number[]; empty: boolean[]; bytes: number };
export type Result = { lang: string; pages: number; articles: number[]; runs: Run[] };

const [lang = '', split = 'test', mode = '', data = 'xquad'] = process.argv.slice(2);
const { pages, questions } = data === 'xquad' ? await loadLanguage(lang) : await loadMlqa(lang, data === 'mlqa-titles');
const chosen = questions.filter((q) => split === 'all' || q.split === split);

function run(name: string, system: System): Run {
  const ranks: number[] = [];
  const empty: boolean[] = [];
  for (const { question, url } of chosen) {
    const found = system.search(question);
    ranks.push(found.indexOf(url) + 1);
    empty.push(found.length === 0);
  }
  return { name, ranks, empty, bytes: system.bytes };
}

const runs: Run[] = [];
if (mode === 'tune') {
  for (const weight of WEIGHTS) runs.push(run(String(weight), own(pages, lang, weight)));
} else {
  for (const name of SYSTEMS) runs.push(run(name, await createSystem(name, pages, lang)));
}
const result: Result = { lang, pages: pages.length, articles: chosen.map((q) => q.article), runs };
process.stdout.write(JSON.stringify(result));
