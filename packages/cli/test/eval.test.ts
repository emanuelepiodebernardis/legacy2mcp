// The evaluation is only as good as its answers: each expected fact is looked for in what the expected calls return.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { callSite, siteSchema } from '@legacy2mcp/runtime';
import { createLegacyApp } from '../../../examples/legacy-app/server.ts';
import { holds, plain, questionsSchema } from '../src/verify.ts';

const read = async (path: string) => JSON.parse(await readFile(new URL(`../../../${path}`, import.meta.url), 'utf8')) as unknown;
// Worked out from two results, so no result states them.
const DERIVED = new Set(['55', '27.40']);

test('each expected fact is in the site', async (t) => {
  const shop = createLegacyApp();
  await new Promise<void>((ready) => { shop.listen(0, '127.0.0.1', ready); });
  t.after(() => { shop.closeAllConnections(); shop.close(); });
  const site = { ...siteSchema.parse(await read('demo/site.json')), origin: `http://127.0.0.1:${(shop.address() as AddressInfo).port}` };
  const questions = questionsSchema.parse(await read('eval/bookshop.json'));
  assert.equal(questions.length, 30);
  for (const question of questions) {
    let text = '';
    for (const { path, args } of question.calls) {
      const page = site.tools.find((tool) => tool.request.path === '/{page}')!;
      const tool = site.tools.find((candidate) => candidate.request.path === path);
      text += ` ${plain(await callSite(site, tool ?? page, tool ? args : { page: path.slice(1) }))}`;
    }
    for (const fact of question.answer) {
      const texts = [fact].flat();
      assert.ok(texts.some((one) => DERIVED.has(one) || holds(text, one)), `${question.id}: ${texts[0]}`);
    }
  }
});

test('the judge reads the same fact in another spelling', () => {
  assert.ok(holds(plain('Open until 7:00\u202fp.m. on Saturday'), '7:00 pm'));
  assert.ok(holds(plain('Written by João Reis'), 'Joao Reis'));
  assert.ok(!holds(plain('Open until 7:00 a.m.'), '7:00 pm'));
});
