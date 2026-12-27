#!/usr/bin/env node
// legacy2mcp: capture, propose, serve, check, verify. Each step reads one file and writes one file, so the owner can
// read and change what lies between two steps.

import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createSiteServer, servedTools, siteSchema } from '@legacy2mcp/runtime';
import type { SiteSpec } from '@legacy2mcp/runtime';
import { analyze, menuOf } from './analyze.ts';
import { compare, readContract } from './contract.ts';
import type { Contract } from './contract.ts';
import { propose } from './propose.ts';
import type { Shape } from './propose.ts';
import { cleanHar } from './recording.ts';
import type { Recording } from './recording.ts';

const USAGE = `legacy2mcp capture <url> --i-own <host> [--manual] [--search word]... [--max-pages n] [--out recording.json]
legacy2mcp import <file.har> --i-own <host> --origin <origin> [--out recording.json]
legacy2mcp propose <recording.json> --title <name> [--shape task|endpoint] [--out site.json]
legacy2mcp serve <site.json> [--port 8787] [--public-url url] [--allow-origin origin]... [--address-header name]
legacy2mcp check <site.json> --contract <contract.json> [--update]
legacy2mcp verify <site.json> --questions <questions.json> --model <provider:model> [--out results.json]`;

const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'));
const save = async (path: string, data: unknown) => {
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`Wrote ${path}`);
};
const loadSite = async (path: string): Promise<SiteSpec> => siteSchema.parse(await readJson(path));

export async function main(argv: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      'i-own': { type: 'string' }, manual: { type: 'boolean' }, search: { type: 'string', multiple: true },
      'max-pages': { type: 'string' }, out: { type: 'string' }, origin: { type: 'string' }, title: { type: 'string' },
      shape: { type: 'string', default: 'task' }, port: { type: 'string', default: '8787' }, 'public-url': { type: 'string' },
      'allow-origin': { type: 'string', multiple: true }, 'address-header': { type: 'string' },
      contract: { type: 'string' }, update: { type: 'boolean' }, questions: { type: 'string' }, model: { type: 'string' },
    },
  });
  const [command, input] = positionals;
  if (!command || !input) { console.error(USAGE); return 2; }

  if (command === 'capture') {
    const { capture } = await import('./capture.ts');
    const recording = await capture({
      url: input, confirmedHost: values['i-own'] ?? '', manual: values.manual, searches: values.search,
      ...(values['max-pages'] ? { maxPages: Number(values['max-pages']) } : {}),
    });
    console.log(`${recording.exchanges.length} answers kept, without cookies, headers, tokens or contacts`);
    await save(values.out ?? 'recording.json', recording);
    return 0;
  }
  if (command === 'import') {
    const origin = new URL(values.origin ?? '').origin;
    if (values['i-own'] !== new URL(origin).host) throw new Error(`Import only a site you own: pass --i-own ${new URL(origin).host}`);
    await save(values.out ?? 'recording.json', cleanHar(await readJson(input), origin));
    return 0;
  }
  if (command === 'propose') {
    if (values.shape !== 'task' && values.shape !== 'endpoint') throw new Error('--shape is task or endpoint');
    const recording = await readJson(input) as Recording;
    const site = propose(recording.origin, values.title ?? new URL(recording.origin).hostname, analyze(recording), values.shape satisfies Shape,
      { charset: recording.charset, menu: menuOf(recording) });
    for (const tool of site.tools) console.log(`${tool.write ? 'writes, not served' : 'read only         '}  ${tool.name}(${tool.params.map((p) => p.name).join(', ')})`);
    await save(values.out ?? 'site.json', site);
    console.log('Read the file, correct the descriptions, and set "approved": true on each tool a visitor may use.');
    return 0;
  }

  const site = await loadSite(input);
  if (!servedTools(site).length) throw new Error('No tool is approved: set "approved": true on the tools a visitor may use');
  if (command === 'serve') {
    const port = Number(values.port);
    const publicUrl = values['public-url'] ?? `http://127.0.0.1:${port}`;
    createSiteServer(site, { publicUrl, allowedOrigins: values['allow-origin'], addressHeader: values['address-header'] })
      .listen(port, '127.0.0.1', () => console.log(`${servedTools(site).length} tools of ${site.title} at ${publicUrl}/mcp`));
    return 0;
  }
  if (command === 'check') {
    if (!values.contract) throw new Error('--contract names the file that keeps the shape of the answers');
    const now = await readContract(site);
    if (values.update) {
      if (now.failed.length) { console.error(now.failed); return 1; }
      await save(values.contract, now.contract);
      return 0;
    }
    const drift = compare(await readJson(values.contract) as Contract, now);
    for (const { call, problem, detail } of drift) console.log(`${problem}  ${call}: ${detail}`);
    console.log(drift.length ? `${drift.length} calls no longer match the site` : 'The site still answers as recorded');
    return drift.length ? 1 : 0;
  }
  if (command === 'verify') {
    const { runQuestions } = await import('./runQuestions.ts');
    const { questionsSchema } = await import('./verify.ts');
    if (!values.questions || !values.model) throw new Error('verify needs --questions and --model');
    const results = await runQuestions(site, questionsSchema.parse(await readJson(values.questions)), values.model);
    const rate = (key: 'tool' | 'args' | 'answer') => `${results.filter((result) => result[key]).length}/${results.length}`;
    console.log(`right tool ${rate('tool')}, right arguments ${rate('args')}, right answer ${rate('answer')}`);
    await save(values.out ?? 'results.json', { model: values.model, date: new Date().toISOString(), results });
    return results.every((result) => result.answer) ? 0 : 1;
  }
  console.error(USAGE);
  return 2;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
