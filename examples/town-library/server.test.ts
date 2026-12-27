import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createTownLibrary } from './server.ts';

interface Question { id: string; question: string; calls: { path: string; args: Record<string, string> }[]; answer: (string | string[])[] }

const server = createTownLibrary();
let base = '';
before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const get = (path: string, init?: RequestInit) => fetch(base + path, { redirect: 'manual', ...init });
const post = (path: string, body: string) => get(path, { method: 'POST', body });

async function read(path: string, args: Record<string, string>): Promise<string> {
  const res = path === '/api/availability'
    ? await post(path, JSON.stringify({ item: Number(args.item) }))
    : await get(`${path}?${new URLSearchParams(args)}`);
  assert.equal(res.status, 200, path);
  const charset = /charset=([\w-]+)/.exec(res.headers.get('content-type') ?? '')?.[1] ?? 'utf-8';
  return new TextDecoder(charset).decode(await res.arrayBuffer());
}

test('every page answers', async () => {
  for (const path of ['/', '/catalogue', '/catalogue?page=2', '/catalogue?page=3', '/catalogue/search', '/catalogue/item/104/the-glass-orchard',
    '/events/2026/12', '/events/2027/01', '/hours', '/membership', '/local-history', '/staff', '/contact', '/login', '/api/new-arrivals', '/files/membership-form.pdf']) {
    assert.equal((await get(path)).status, 200, path);
  }
  for (const path of ['/whatson', '/events', '/loans', '/logout']) assert.equal((await get(path)).status, 302, path);
  assert.equal((await get('/nothing')).status, 404);
  assert.equal((await post('/api/availability', 'null')).status, 400);
  assert.equal((await post('/contact', 'name=a')).status, 200);
  assert.equal((await post('/newsletter', 'email=a@example.com')).status, 200);
});

test('loans need a session and can be removed', async () => {
  const login = await post('/login', 'card=LIB-0042&pin=1234');
  const headers = { cookie: login.headers.get('set-cookie')!.split(';')[0]! };
  assert.match(await (await get('/loans', { headers })).text(), /action=delete&id=1/);
  assert.equal((await get('/loans?action=delete&id=1', { headers })).status, 302);
  assert.doesNotMatch(await (await get('/loans', { headers })).text(), /action=delete&id=1/);
});

test('every answer is on the page it points to', async () => {
  const questions: Question[] = JSON.parse(readFileSync(new URL('./questions.json', import.meta.url), 'utf8'));
  assert.equal(questions.length, 20);
  for (const q of questions) {
    for (const call of q.calls) {
      const text = await read(call.path, call.args);
      for (const fact of q.answer) assert.ok([fact].flat().some((f) => text.includes(f)), `${q.id} ${call.path}: ${fact}`);
    }
  }
});
