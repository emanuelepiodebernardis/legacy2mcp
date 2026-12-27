// Runs the same cases on each model and prints where they differ.
//   node packages/providers/src/probe.ts --models openai:<model>,anthropic:<model>,gemini:<model> [--repeat n]
//     [--json file]
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { CASES } from './cases.ts';
import { KEY_VARIABLES, PROVIDERS, createSession } from './index.ts';
import type { ProviderName } from './index.ts';

const TIMEOUT_MS = 120_000;

export interface Result {
  model: string;
  case: string;
  status: 'pass' | 'fail' | 'not run';
  // The first reason a run failed, or why the case did not run.
  reason?: string;
  // With more than one run of each case, how many of them passed.
  passes?: number;
  runs?: number;
  // The models the provider named in its answers: a gateway may answer with several.
  answeredBy?: string[];
}

export async function probe(
  models: string[], env: Record<string, string | undefined>, send?: typeof fetch, repeat = 1,
): Promise<Result[]> {
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error('the number of runs must be a whole number of 1 or more');
  // Every name is read before any call, so a typo does not cost a run.
  const targets = models.map((spec) => {
    const at = spec.indexOf(':');
    const provider = spec.slice(0, at) as ProviderName;
    const model = spec.slice(at + 1);
    if (at < 0 || !Object.hasOwn(PROVIDERS, provider) || !model) {
      throw new Error(`"${spec}" is not <provider>:<model> with a provider among ${Object.keys(PROVIDERS)}`);
    }
    return { spec, provider, model };
  });

  const results: Result[] = [];
  for (const { spec, provider, model } of targets) {
    const variable = KEY_VARIABLES[provider];
    const baseUrl = provider === 'openai' || provider === 'openai-responses' ? env.OPENAI_BASE_URL : undefined;
    const apiKey = env[variable]?.trim();
    for (const { name, run } of CASES) {
      const result: Result = { model: spec, case: name, status: 'pass' };
      results.push(result);
      if (!apiKey) {
        Object.assign(result, { status: 'not run', reason: `${variable} is not set` });
        continue;
      }
      const answeredBy = new Set<string>();
      let passes = 0;
      for (let at = 0; at < repeat; at += 1) {
        try {
          // A session for each run, so none depends on another.
          const session = createSession({ provider, model, apiKey, baseUrl, fetch: send });
          await run({
            ...session,
            async chat(request) {
              const answer = await session.chat(request);
              if (answer.model) answeredBy.add(answer.model);
              return answer;
            },
          }, AbortSignal.timeout(TIMEOUT_MS));
          passes += 1;
        } catch (error) {
          result.status = 'fail';
          result.reason ??= (error as Error).message.replaceAll(apiKey, '[key]');
        }
      }
      if (repeat > 1) Object.assign(result, { passes, runs: repeat });
      if (answeredBy.size) result.answeredBy = [...answeredBy];
    }
  }
  return results;
}

const cell = ({ status, passes, runs }: Result) => (runs ? `${passes}/${runs}` : status);

export function matrix(results: Result[]): string {
  const models = [...new Set(results.map((result) => result.model))];
  const names = [...new Set(results.map((result) => result.case))];
  const width = Math.max(...names.map((name) => name.length));
  const row = (head: string, cells: string[]) => [
    head.padEnd(width), ...cells.map((cell, index) => cell.padEnd(Math.max(models[index]!.length, 7))),
  ].join('  ').trimEnd();
  const lines = [
    row('case', models),
    ...names.map((name) => row(name, models.map((model) => (
      cell(results.find((result) => result.model === model && result.case === name)!)
    )))),
  ];
  const reasons = results.filter((result) => result.reason)
    .map((result) => `${result.status}: ${result.model}, ${result.case}: ${result.reason}`);
  const answered = models.flatMap((model) => {
    const given = new Set(results.filter((result) => result.model === model).flatMap((result) => result.answeredBy ?? []));
    return given.size ? [`answered by: ${model}: ${[...given].join(', ')}`] : [];
  });
  return [...lines, ...[answered, reasons].flatMap((part) => (part.length ? ['', ...part] : []))].join('\n');
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { models: { type: 'string' }, repeat: { type: 'string' }, json: { type: 'string' } },
  });
  if (!values.models) {
    console.error('Usage: probe.ts --models <provider>:<model>[,...] [--repeat n] [--json file]');
    process.exit(2);
  }
  const results = await probe(
    values.models.split(',').map((spec) => spec.trim()), process.env, undefined, Number(values.repeat ?? 1),
  );
  console.log(matrix(results));
  if (values.json) await writeFile(values.json, `${JSON.stringify(results, null, 2)}\n`);
  // A run with a failed or skipped case is not a success.
  process.exitCode = results.every((result) => result.status === 'pass') ? 0 : 1;
}
