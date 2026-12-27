// CLI: node packages/search-bench/src/main.ts [--data xquad|mlqa|mlqa-titles] [--lang en,zh] [--split dev|test|all] [--tune] [--embeddings] [--json file]
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { loadSiteIndex, PINS } from './aiconnect.ts';
import { asLanguage, LANGUAGES, loadLanguage } from './data.ts';
import { embeddingRuns, MODEL, RRF_K } from './embeddings.ts';
import { bootstrap, score } from './metrics.ts';
import { downloadMlqa, MLQA_LANGUAGES } from './mlqa.ts';
import { GRAM_WEIGHT } from './systems.ts';
import type { Result } from './worker.ts';

const PROCESSES = 4;

const { values } = parseArgs({
  options: {
    data: { type: 'string', default: 'xquad' },
    lang: { type: 'string' },
    split: { type: 'string', default: 'test' },
    tune: { type: 'boolean', default: false },
    embeddings: { type: 'boolean', default: false },
    json: { type: 'string' },
  },
});
const data = values.data;
if (!['xquad', 'mlqa', 'mlqa-titles'].includes(data)) throw new Error('--data must be xquad, mlqa or mlqa-titles');
const mlqa = data !== 'xquad';
// MLQA is only ever run on its test files: nothing is chosen on it.
if (mlqa && (values.tune || values.embeddings || values.split !== 'test')) {
  throw new Error('MLQA takes neither --tune, --embeddings nor another --split');
}
const languages = values.lang ? values.lang.split(',').map(asLanguage) : mlqa ? [...MLQA_LANGUAGES] : [...LANGUAGES];
// Weights are only ever tuned on the dev split.
const split = values.tune ? 'dev' : values.split;
if (!['dev', 'test', 'all'].includes(split)) throw new Error('--split must be dev, test or all');

// Downloaded once here, so that the workers only read them.
if (!values.tune) for (const name of ['main', 'pr1154'] as const) await loadSiteIndex(name);

if (mlqa) await downloadMlqa();

const worker = fileURLToPath(new URL('worker.ts', import.meta.url));
const results: Result[] = [];
let next = 0;
await Promise.all(Array.from({ length: PROCESSES }, async () => {
  while (next < languages.length) {
    const i = next++;
    const args = [worker, languages[i]!, split, values.tune ? 'tune' : '', data];
    const { stdout } = await promisify(execFile)(process.execPath, args, { maxBuffer: 64 * 1024 * 1024 });
    results[i] = JSON.parse(stdout) as Result;
  }
}));

// One language at a time in this process, so that the model is loaded once and uses at most 4 threads.
const timings: Record<string, Awaited<ReturnType<typeof embeddingRuns>>['timing']> = {};
const embeddings = values.embeddings && !values.tune;
if (embeddings) {
  for (const [i, lang] of languages.entries()) {
    const { pages, questions } = await loadLanguage(lang);
    const chosen = questions.filter((q) => split === 'all' || q.split === split);
    const { runs, timing } = await embeddingRuns(lang, split, pages, chosen);
    results[i]!.runs.push(...runs);
    timings[lang] = timing;
    console.error(`${lang}: done (${i + 1}/${languages.length})`);
  }
}

const percent = (value: number) => (100 * value).toFixed(1);
const signed = (value: number) => `${value > 0 ? '+' : ''}${percent(value)}`;
const names = results[0]!.runs.map((run) => run.name);
const summary = results.map(({ lang, pages, articles, runs }) => ({
  lang,
  pages,
  questions: articles.length,
  systems: Object.fromEntries(runs.map((r) => [r.name, { ...score(r.ranks, r.empty), indexBytes: r.bytes }])),
}));
const mean = (name: string, key: 'top1' | 'top5' | 'mrr10' | 'empty' | 'indexBytes') =>
  summary.reduce((sum, row) => sum + row.systems[name]![key], 0) / summary.length;

function table(header: string[], rows: string[][]) {
  for (const row of [header, header.map(() => '---'), ...rows]) console.log(`| ${row.join(' | ')} |`);
}

if (values.tune) {
  console.log(`Mean top1 (%) on the dev split, ${languages.length} languages`);
  table(['gramWeight', 'top1'], names.map((name) => [name, percent(mean(name, 'top1'))]));
} else {
  console.log(`Data: ${data}. Split: ${split}. gramWeight ${GRAM_WEIGHT}. Cells: top1 / top5 / empty (%)\n`);
  const cell = (top1: number, top5: number, empty: number) => [top1, top5, empty].map(percent).join(' / ');
  const interval = (rows: Result[], a = 'words+grams', b = 'aiconnect-pr1154') => {
    const ranks = (name: string) => rows.flatMap((row) => row.runs.find((run) => run.name === name)!.ranks);
    // Over several languages each one weighs the same, as in the means, however many questions it has.
    const weights = mlqa && rows.length > 1 ? rows.flatMap((row) => row.articles.map(() => 1 / row.articles.length)) : undefined;
    return bootstrap(ranks(a), ranks(b), rows.flatMap((row) => row.articles), weights);
  };
  const differences = Object.fromEntries(results.map((result) => [result.lang, interval([result])]));
  // All languages pooled: an article is resampled with its questions in every language.
  const overall = interval(results);
  const text = ({ difference, low, high }: typeof overall) => `${signed(difference)} [${signed(low)}, ${signed(high)}]`;
  table(['lang', 'n', ...names, 'words+grams - pr1154, top1 points [95%]'], [
    ...summary.map((row) => [row.lang, String(row.questions),
      ...names.map((name) => cell(row.systems[name]!.top1, row.systems[name]!.top5, row.systems[name]!.empty)),
      text(differences[row.lang]!)]),
    ['mean', '', ...names.map((name) => cell(mean(name, 'top1'), mean(name, 'top5'), mean(name, 'empty'))), text(overall)],
  ]);
  console.log('\nMean over languages');
  table(['system', 'MRR@10', 'index size (MB of JSON)'], names.map((name) =>
    [name, mean(name, 'mrr10').toFixed(3), (mean(name, 'indexBytes') / 1e6).toFixed(2)]));

  const against = (name: string) => ({
    perLanguage: Object.fromEntries(results.map((result) => [result.lang, interval([result], name, 'words+grams')])),
    overall: interval(results, name, 'words+grams'),
  });
  const extra = embeddings ? { hybrid: against('hybrid'), embeddings: against('embeddings') } : null;
  if (extra) {
    console.log('\nTop1 points against words+grams [95%]');
    table(['lang', 'hybrid - words+grams', 'embeddings - words+grams'], [...languages, 'mean'].map((lang) =>
      [lang, ...[extra.hybrid, extra.embeddings].map((d) => text(lang === 'mean' ? d.overall : d.perLanguage[lang]!))]));
    console.log('\nTime per query (ms)');
    table(['lang', 'words+grams', 'embeddings', 'seconds to embed the pages'], languages.map((lang) => {
      const t = timings[lang]!;
      return [lang, t['words+grams'].toFixed(2), t.embeddings.toFixed(1), t.pageSeconds.toFixed(1)];
    }));
  }

  // Only a full test run is saved under its date; any other run is saved where --json says.
  const date = new Date().toISOString().slice(0, 10);
  const file = values.json ? resolve(values.json)
    : split === 'test' && !values.lang ? fileURLToPath(new URL(`../results/${date}${mlqa ? `-${data}` : ''}${embeddings ? '-embeddings' : ''}.json`, import.meta.url)) : null;
  if (file) {
    await mkdir(dirname(file), { recursive: true });
    const report = { date, data, split, gramWeight: GRAM_WEIGHT, node: process.version, aiconnect: PINS, languages: summary,
      topOneDifference: { perLanguage: differences, overall },
      ...(extra && { model: MODEL, rrfK: RRF_K, againstWordsGrams: extra, msPerQuery: timings }) };
    await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\nSaved ${file}`);
  }
}
