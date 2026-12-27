import assert from 'node:assert/strict';
import { test } from 'node:test';
import { siteSchema } from '@legacy2mcp/runtime';
import { analyze, menuOf } from '../src/analyze.ts';
import { mayFollow } from '../src/capture.ts';
import { compare, readContract } from '../src/contract.ts';
import { propose } from '../src/propose.ts';
import { cleanHar } from '../src/recording.ts';

const ORIGIN = 'http://old.example';
interface Sent { method?: string; postData?: object; type?: string; status?: number }
const entry = (path: string, text: string, { method = 'GET', postData, type = 'text/html', status = 200 }: Sent = {}) => (
  { request: { method, url: ORIGIN + path, postData }, response: { status, content: { mimeType: type, text } } });
const record = (...entries: object[]) => cleanHar({ log: { entries } }, ORIGIN);
const page = (title: string, body = '') => `<title>${title}</title><body>${body}`;
const toolsOf = (...entries: object[]) => propose(ORIGIN, 'Old', analyze(record(...entries))).tools;

test('follows what a visitor reads, and nothing that may act', () => {
  const may = (path: string) => mayFollow(new URL(path, ORIGIN));
  for (const path of ['/f.php?action=viewtopic&t=1', '/modules.php?op=modload', '/lavori-cancellati.html', '/remove-rifiuti.html', '/x.php?do=showforum']) assert.ok(may(path), path);
  for (const path of ['/logout.php', '/userdelete.php?id=1', '/f.php?action=delete', '/deleteItem.do', '/x.php?do=addreply', '/cancella.php?id=2', '/x.php?logout=1', '/x.php?op=elimina', '/cart?action=buy_now']) assert.ok(!may(path), path);
});

test('takes the pages of a site with one script apart, with the fields its forms send hidden', () => {
  const form = '<form><input type="hidden" name="option" value="com_search"><input type="hidden" name="lang" value="it"><input name="word"></form>';
  const tools = toolsOf(entry('/index.php', page('Home', form)), entry('/index.php?option=com_search&lang=it&word=a', page('Search')),
    entry('/index.php?option=com_content&id=3', page('Hours')), entry('/index.php?option=com_content&id=5', page('Taxes')));
  const find = (name: string) => tools.find((tool) => tool.name === name);
  assert.deepEqual(find('search_site')?.request.fixed, { option: 'com_search', lang: 'it' });
  assert.deepEqual(find('get_content')?.request.fixed, { option: 'com_content' });
});

test('says what a number in an address opens', () => {
  const [tool] = toolsOf(entry('/index.php?page=12&cat=3', page('Opening hours')), entry('/index.php?page=13&cat=3', page('Taxes')));
  assert.match(tool?.params[0]?.description ?? '', /12 is "Opening hours"; 13 is "Taxes"/);
});

test('takes a session out of addresses, and reads names and searches in the charset of the site', () => {
  const recording = record(entry('/info.jsp;jsessionid=8A1F3C2B9D0E4F5A6B7C8D9E0F1A2B3C?PHPSESSID=abc&cat=1', page('Info'), { type: 'text/html; charset=windows-1252' }),
    entry('/atti.asp?tipo=attivit%E0', page('Atti')), entry('/sanit%E0.htm', page('Sanità')));
  assert.equal(recording.charset, 'windows-1252');
  assert.deepEqual(recording.exchanges.map(({ path, query }) => [path, query]), [['/info.jsp', { cat: '1' }], ['/atti.asp', { tipo: 'attività' }], ['/sanit%E0.htm', {}]]);
});

test('names pages of ASP.NET, and does not take their wrapper for a form that writes', () => {
  const wrapped = (name: string) => page(name, `<form method="post"><input type="hidden" name="__VIEWSTATE" value="x"><h2>${name}</h2></form>`);
  const tools = toolsOf(entry('/Hours.aspx', wrapped('Hours')), entry('/Offices.aspx', wrapped('Offices')), entry('/Taxes.aspx', wrapped('Taxes')));
  assert.deepEqual(tools.map((tool) => tool.name), ['read_page']);
  assert.match(tools[0]!.description, /Hours.aspx is "Hours"; Offices.aspx is "Offices"/);
});

test('finds the menu that every page repeats, when it is long', () => {
  const menu = (count: number) => Array.from({ length: count }, (_, i) => `<a href="/m${i}">M${i}</a>`).join('');
  const site = (count: number) => record(...[1, 2, 3, 4, 5].map((n) => entry(`/p${n}`, page(`P${n}`, `${menu(count)}<a href="/only${n}">x</a>`))));
  assert.equal(menuOf(site(30)).length, 30);
  assert.deepEqual(menuOf(site(5)), []);
});

test('offers a POST that answers with data, but only the owner can say that it reads', () => {
  const postData = { mimeType: 'application/json', text: '{"id":104,"note":"private"}' };
  const recording = record(entry('/api/availability', '{"copies":2}', { method: 'POST', postData, type: 'application/json' }));
  assert.doesNotMatch(JSON.stringify(recording), /private/);
  const site = propose(ORIGIN, 'Old', analyze(recording));
  assert.deepEqual([site.tools[0]?.write, site.tools[0]?.params.map((param) => [param.name, param.in, param.type])], [true, [['id', 'body', 'integer'], ['note', 'body', 'string']]]);
  const allowed = { ...site, tools: site.tools.map((tool) => ({ ...tool, write: false })) };
  assert.throws(() => siteSchema.parse(allowed));
  allowed.tools[0]!.ownerSaysReadOnly = true;
  siteSchema.parse(allowed);
});

test('notices a page that is gone while the site answers 200', async () => {
  const site = propose(ORIGIN, 'Old', analyze(record(entry('/hours.php', page('Hours')))));
  for (const tool of site.tools) tool.approved = true;
  const answer = (title: string) => async () => new Response(page(title), { headers: { 'Content-Type': 'text/html' } });
  const { contract } = await readContract(site, answer('Hours'));
  assert.equal(compare(contract, await readContract(site, answer('Hours'))).length, 0);
  assert.equal(compare(contract, await readContract(site, answer('Page not found'))).length, 1);
});
