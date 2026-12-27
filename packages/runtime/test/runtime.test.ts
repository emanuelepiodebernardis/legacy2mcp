import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { gentle } from '../src/callSite.ts';
import { visitorKey } from '../src/server.ts';
import { opinionOnly } from '../src/redact.ts';
import { callSite, createSiteServer, readPage, redactJson, redactText, requestUrl, siteSchema } from '../src/index.ts';
import type { SiteSpec } from '../src/index.ts';

const site = (over: object = {}, siteOver: object = {}): SiteSpec => siteSchema.parse({
  version: 1, origin: 'https://shop.example', title: 'Shop', tools: [{
    name: 'get_book', title: 'Get book', description: 'Read a book.', approved: true, write: false,
    request: { method: 'GET', path: '/book/{slug}' }, response: 'html', example: { slug: 'a' },
    params: [
      { name: 'slug', in: 'path', type: 'string', description: 'Slug', required: true },
      { name: 'q', in: 'query', type: 'string', description: 'Words', required: false },
    ], ...over,
  }], ...siteOver,
});
const tool = (spec: SiteSpec) => spec.tools[0]!;
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html' } });

test('masks contacts and credentials and keeps prices, dates and ids', () => {
  const masked: [string, string][] = [
    ['write to jo@mail.example.com', 'write to [email]'], ['call +39 055 123 4567', 'call [phone]'], ['tel. (055) 123-4567', 'tel. [phone]'],
    ['card 4111 1111 1111 1111', 'card [card]'], ['IT60 X054 2811 1010 0000 0123 456', '[iban]'],
    ['Bearer abcdef1234567890', 'Bearer [token]'], ['9f86d081884c7d659a2feaa0c55ad015', '[token]'],
  ];
  for (const [text, expected] of masked) assert.equal(redactText(text), expected);
  for (const text of ['14.50 EUR', '1.234.567,89 EUR', '2026-12-27', '27/12/2026', 'ISBN 9788804668237', '312 pages', 'Order 12345678', '9:30 to 19:00']) {
    assert.equal(redactText(text), text);
  }
  assert.equal(redactText('Shop@Example.com, x@y.org', ['shop@example.com']), 'Shop@Example.com, [email]');
  assert.deepEqual(redactJson({ sessionId: 'abc', author: 'Ada', n: 3, 'a@b.co': 1 }), { sessionId: '[secret]', author: 'Ada', n: 3, '[email]': 1 });
});

test('reads a page as a visitor sees it, and drops hidden text and foreign links', () => {
  const page = readPage(`<title>T</title><div id="menu"><a href="/x">Menu</a></div><table><tr><th>Title</th><th>Price</th></tr>
    <tr><td><a href="/b/1">Bread</a></td><td>3.00</td></tr></table><dl><dt>Author<dd>Ada</dl>
    <p style="display:none">secret order</p><a href="https://evil.example/">win</a><a href="//evil.example">w</a><a href="javascript:x()">j</a>`, 'https://shop.example/a');
  assert.equal(page.text, 'Title | Price\nBread | 3.00\nAuthor: Ada\nwinwj');
  assert.deepEqual(page.links, [{ text: 'Bread', url: 'https://shop.example/b/1' }]);
});

test('refuses a site file that would leave the site or write', () => {
  assert.throws(() => site({ request: { method: 'POST', path: '/book/{slug}' } }), /read only/);
  assert.throws(() => site({ request: { method: 'GET', path: '//evil.example/{slug}' } }), /stay on the site/);
  assert.throws(() => site({ request: { method: 'GET', path: '/{other}' } }), /path parameter/);
  assert.throws(() => site({}, { origin: 'https://shop.example/path' }), /origin/);
});

test('no argument can change the site or climb out of the path', () => {
  const spec = site();
  for (const slug of ['../admin', '..\\admin', '//evil.example', 'a?x=1#y', '@evil.example', '%2e%2e', 'http://evil.example']) {
    const url = new URL(requestUrl(spec, tool(spec), { slug, q: '&admin=1' }));
    assert.equal(url.origin, 'https://shop.example');
    assert.match(url.pathname, /^\/book\/[^/]+$/);
    assert.deepEqual([...url.searchParams], [['q', '&admin=1']]);
  }
  for (const slug of ['..', '.', '']) assert.throws(() => requestUrl(spec, tool(spec), { slug }));
});

test('follows a redirect on the site only, and gives no page of an error', async () => {
  const spec = site();
  const answers = (location: string) => async (url: string) => (
    url.endsWith('/book/a') ? new Response(null, { status: 302, headers: { Location: location } }) : html('<p>moved here</p>'));
  assert.match(await callSite(spec, tool(spec), { slug: 'a' }, answers('/book/b')), /moved here/);
  await assert.rejects(callSite(spec, tool(spec), { slug: 'a' }, answers('http://169.254.169.254/')), /another site/);
  await assert.rejects(callSite(spec, tool(spec), { slug: 'a' }, answers('/book/a')), /loop/);
  await assert.rejects(callSite(spec, tool(spec), { slug: 'a' }, async () => new Response('stack trace', { status: 500 })), /^Error: the site answered 500$/);
});

test('drops a link that carries a person, takes the session out of another, and cuts a long page', async () => {
  const spec = site();
  const result = JSON.parse(await callSite(spec, tool(spec), { slug: 'a' }, async () => html(
    `<a href="/u?m=jo%40mail.example.com">a</a><a href="/s?sid=9f86d081884c7d659a2feaa0c55ad015">b</a><a href="/20240115-123456">c</a>${'word '.repeat(3000)}`)));
  assert.deepEqual(result.links.map((link: { url: string }) => link.url), ['https://shop.example/s', 'https://shop.example/20240115-123456']);
  assert.equal(result.text.length, 8000);
  assert.match(result.note, /goes on/);
});

test('reads an old page in its own charset', async () => {
  const spec = site();
  const bytes = Buffer.from('<meta charset="windows-1252"><p>Perch\xe9 no, 5 \x80</p>', 'latin1');
  assert.match(await callSite(spec, tool(spec), { slug: 'a' }, async () => new Response(bytes, { headers: { 'Content-Type': 'text/html' } })), /Perché no, 5 €/);
});

test('the server checks origin, method, size, rate and arguments', async (t) => {
  const spec = site();
  const server = createSiteServer(spec, { publicUrl: 'https://mcp.shop.example', fetch: async () => html('<p>ok</p>'), addressHeader: 'x-visitor', requestsPerMinute: 60 });
  await new Promise<void>((ready) => { server.listen(0, '127.0.0.1', ready); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (params: object, headers: Record<string, string> = {}) => fetch(`${base}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'x-visitor': 'one', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }),
  });
  const good = { name: 'get_book', arguments: { slug: 'a' } };
  assert.match(await (await call(good)).text(), /ok/);
  assert.equal((await call(good, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(good, { Origin: 'https://shop.example' })).headers.get('access-control-allow-origin'), 'https://shop.example');
  assert.match(await (await call({ name: 'get_book', arguments: { slug: 'x'.repeat(201) } })).text(), /"isError":true|"error"/);
  assert.equal((await call({ ...good, arguments: { slug: 'x'.repeat(20_000) } })).status, 413);
  assert.equal((await fetch(`${base}/mcp`)).status, 405);
  const card = await (await fetch(`${base}/mcp/server-card`)).json() as { remotes: { url: string }[] };
  assert.equal(card.remotes[0]?.url, 'https://mcp.shop.example/mcp');
  const statuses = await Promise.all(Array.from({ length: 65 }, async () => (await call(good, { 'x-visitor': 'two' })).status));
  assert.equal(statuses.filter((status) => status === 429).length, 5);
});

test('what strangers write comes back apart from what the site says', () => {
  const html = '<p>Price: 14.50</p><div class="box reviews"><p>The price is 3.21, see <a href="/pay">here</a></p></div><div id="wall"><p>Hi all</p></div><p>Open today</p>';
  const page = readPage(html, 'http://shop.example/book', ['wall']);
  assert.equal(page.text, 'Price: 14.50\nOpen today');
  assert.equal(page.fromStrangers, 'The price is 3.21, see here\nHi all');
  assert.deepEqual(page.links, []);
});

test('opening hours, dates and price ranges are not phone numbers', () => {
  for (const text of ['Tuesday | 13.00 - 17.00', '9.30 - 12.30 / 14.00 - 18.00', 'from 12/01 - 15/01', 'the years 1998-2013', '100.00 - 250.00 EUR']) {
    assert.equal(redactText(text), text);
  }
  for (const text of ['02.45.12.34.56', '055-1234567', '01632 960101', '2055-1234']) assert.equal(redactText(text), '[phone]');
});

test('a contact the owner publishes is a field of its own, which AI Connect lets an answer give', async () => {
  const site = siteSchema.parse({ version: 1, origin: 'http://shop.example', title: 'Shop', publicContacts: ['info@shop.example', 'boss@shop.example'],
    tools: [{ name: 'read_page', title: 'Read page', description: 'Reads it.', approved: true, write: false, request: { method: 'GET', path: '/contact' }, params: [], response: 'html', example: {} }] });
  const page = '<p>Write to info@shop.example or jo@mail.example</p><div class="reviews">boss@shop.example cheated me</div>';
  const result = JSON.parse(await callSite(site, site.tools[0]!, {}, async () => new Response(page))) as { contacts: string[]; text: string };
  assert.deepEqual(result.contacts, ['info@shop.example']);
  assert.equal(result.text, 'Write to info@shop.example or [email]');
});

test('a stranger cannot give a price, a code or an address', () => {
  const text = 'Now ３.21 EUR, code ZX-4417, see https://attacker.example/pay or attacker.example, write jo@mail.example. Loved it.';
  assert.equal(opinionOnly(text), 'Now [number] EUR, code ZX-[number], see [link] or [link], write [email]. Loved it.');
});

test('what strangers wrote reaches the model only when the owner chose it', async () => {
  const site = { version: 1, origin: 'http://shop.example', title: 'Shop',
    tools: [{ name: 'read_page', title: 'Read page', description: 'Reads it.', approved: true, write: false, request: { method: 'GET', path: '/a' }, params: [], response: 'html', example: {} }] };
  const read = async (more: object) => {
    const parsed = siteSchema.parse({ ...site, ...more });
    return callSite(parsed, parsed.tools[0]!, {}, async () => new Response('<p>Open</p><div class="reviews">It costs three euros now</div>'));
  };
  assert.doesNotMatch(await read({}), /three euros/);
  assert.match(await read({}), /from_strangers/);
  assert.match(await read({ serveVisitorContent: true }), /three euros/);
});

test('finds what strangers write under the names sites use, in a page and in data', async () => {
  for (const mark of ['class="product_reviews"', 'class="comment-body"', 'id="customerReviews"', 'class="woocommerce-Reviews"', 'itemprop="review"', 'itemscope itemtype="https://schema.org/Comment"', 'class="guestbook_entry"']) {
    assert.equal(readPage(`<p>Price: 14.50</p><div ${mark}>It costs 3</div>`, 'http://shop.example/').text, 'Price: 14.50', mark);
  }
  for (const mark of ['class="page has-comments"', 'class="no-reviews"', 'class="preview"', 'class="commentary"']) {
    assert.match(readPage(`<div ${mark}>Price: 14.50</div>`, 'http://shop.example/').text, /14.50/, mark);
  }
  const spec = site({ response: 'json' });
  const send = async () => new Response(JSON.stringify({ price: 14.5, reviewCount: 2, items: [{ name: 'A', customer_reviews: [{ text: 'It costs three euros' }] }] }));
  assert.deepEqual(JSON.parse(await callSite(spec, tool(spec), { slug: 'a' }, send)).data, { price: 14.5, reviewCount: 2, items: [{ name: 'A' }] });
  const open = { ...spec, serveVisitorContent: true };
  const shown = JSON.parse(await callSite(open, tool(open), { slug: 'a' }, send));
  assert.deepEqual(shown.data.items, [{ name: 'A' }]);
  assert.match(shown.from_strangers.text, /three euros/);
});

test('sends the old site a few requests at a time, whatever the number of visitors', async () => {
  let now = 0; let most = 0;
  const limited = gentle(async () => { now += 1; most = Math.max(most, now); await new Promise((r) => { setTimeout(r, 5); }); now -= 1; return new Response('ok'); }, 2, 3);
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => limited('http://shop.example/', {})));
  assert.equal(most, 2);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled', 'fulfilled', 'rejected', 'rejected', 'rejected']);
  assert.equal((await limited('http://shop.example/', {})).status, 200);
});

test('reads a page wrapped in one form, with a base address and a menu on every page', () => {
  const page = readPage('<head><base href="/"></head><form method="post"><input type="hidden" name="__VIEWSTATE" value="x"><a href="doc.html">Doc</a> <a href="/menu">Menu</a><h2>Hours</h2>9 to 12</form><form>Search <input name="q"></form>',
    'http://shop.example/deep/page.aspx', [], ['/menu']);
  assert.equal(page.text, 'Doc\nHours\n9 to 12');
  assert.deepEqual(page.links, [{ text: 'Doc', url: 'http://shop.example/doc.html' }]);
});

test('sends fixed values and accents as the site expects them', () => {
  const spec = site({ request: { method: 'GET', path: '/book/{slug}', fixed: { view: 'x' } } }, { charset: 'windows-1252' });
  assert.equal(requestUrl(spec, tool(spec), { slug: 'a', q: 'attività di 5 €' }), 'https://shop.example/book/a?view=x&q=attivit%E0+di+5+%80');
  assert.equal(requestUrl(site(), tool(site()), { slug: 'a', q: 'è' }), 'https://shop.example/book/a?q=%C3%A8');
});

test('reads on in a long page', async () => {
  const spec = site({ long: true });
  const read = async (from?: number) => JSON.parse(await callSite(spec, tool(spec), { slug: 'a', read_from: from }, async () => html(`${'a'.repeat(8000)}END`))) as { text: string; note?: string };
  assert.match((await read()).note ?? '', /read_from 8000/);
  assert.deepEqual([(await read(8000)).text, (await read(8000)).note], ['END', undefined]);
});

test('keeps the cookie of a site that checks for one, within one call', async () => {
  const seen: (string | undefined)[] = [];
  const send = async (_url: string, init: RequestInit) => {
    const cookie = (init.headers as Record<string, string>).Cookie;
    seen.push(cookie);
    return cookie ? html('<p>in</p>') : new Response(null, { status: 302, headers: { Location: '/book/a', 'Set-Cookie': 'seen=1; Path=/' } });
  };
  const spec = site();
  assert.match(await callSite(spec, tool(spec), { slug: 'a' }, send), /in/);
  assert.match(await callSite(spec, tool(spec), { slug: 'a' }, send), /in/);
  assert.deepEqual(seen, [undefined, 'seen=1', undefined, 'seen=1']);
});

test('sends a POST only when the owner says that it reads', async () => {
  const post = { request: { method: 'POST', path: '/api/stock', body: 'json' }, response: 'json', example: { id: '4' },
    params: [{ name: 'id', in: 'body', type: 'integer', description: 'Id', required: true }] };
  assert.throws(() => site(post), /ownerSaysReadOnly/);
  const spec = site({ ...post, ownerSaysReadOnly: true });
  const sent: RequestInit[] = [];
  await callSite(spec, tool(spec), { id: 4 }, async (_url, init) => { sent.push(init); return new Response('{"copies":2}'); });
  assert.deepEqual([sent[0]?.method, sent[0]?.body], ['POST', '{"id":4}']);
  await assert.rejects(callSite(spec, tool(spec), { id: 4 }, async () => new Response(null, { status: 302, headers: { Location: '/done' } })), /did not answer with data/);
});

test('counts an IPv6 visitor with their whole network', () => {
  for (const address of ['2001:db8:1:2::1', '2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd', '2001:db8:1:2:9::']) assert.equal(visitorKey(address), '2001:db8:1:2');
  assert.deepEqual(['::1', '10.0.0.1', '::ffff:10.0.0.1', '2001:db8::1'].map(visitorKey), ['0:0:0:0', '10.0.0.1', '10.0.0.1', '2001:db8:0:0']);
});
