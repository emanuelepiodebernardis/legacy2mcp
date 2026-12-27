// Web site of the fictional Wrenford Town Library. All names, people and figures are made up.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

interface Book { id: number; title: string; author: string; year: number; format: string; isbn: string; shelf: string; about: string }

const adjectives = ['Silent', 'Crooked', 'Winter', 'Paper', 'Distant', 'Copper', 'Hollow', 'Northern', 'Borrowed', 'Quiet'];
const nouns = ['Harbour', 'Garden', 'Letter', 'Bridge', 'Lantern', 'River', 'Staircase', 'Almanac', 'Ferry'];
const writers = ['Ada Pennock', 'Tom Ashdown', 'Priya Sethi', 'Luc Marchetti', 'Helen Ostrow', 'Sam Okafor', 'Greta Lindqvist'];
const formats = ['Book', 'Book', 'Book', 'Large print', 'Audiobook', 'DVD'];
const special: Record<number, Partial<Book>> = {
  104: { title: 'The Glass Orchard', author: 'Marion Teale', year: 2009, format: 'Book', shelf: 'FIC TEA', about: 'A widow restores a Victorian greenhouse and finds the diaries of its first gardener.' },
  117: { title: 'Bees of the Wrenford Valley', author: 'Dr. Owen Pryce', year: 1998, format: 'Book', shelf: '595.79 PRY', about: 'A local field guide to thirty species of wild bee.' },
  152: { title: 'The Lighthouse Accounts', author: 'Marion Teale', year: 2013, format: 'Audiobook', shelf: 'AUD TEA', about: 'Read by Colin Ferris. Running time 9 hours 20 minutes.' },
  183: { title: 'Steam on the Branch Line', author: 'Arthur Bell', year: 2006, format: 'DVD', shelf: 'DVD 385', about: 'Archive film of the Wrenford railway, 74 minutes.' },
};
const books: Book[] = Array.from({ length: 90 }, (_, i) => ({
  id: 101 + i,
  title: `The ${adjectives[i % 10]} ${nouns[i % 9]}`,
  author: writers[(i * 3) % 7]!,
  year: 1985 + ((i * 7) % 29),
  format: formats[(i * 5) % 6]!,
  isbn: `978-0-0000-${String(1000 + i)}-${i % 10}`,
  shelf: `FIC ${writers[(i * 3) % 7]!.split(' ')[1]!.slice(0, 3).toUpperCase()}`,
  about: 'A novel from our general collection.',
  ...special[101 + i],
}));

const events = [
  { date: '2026-12-03', time: '10:30', title: 'Rhyme Time', branch: 'Harbour Street', note: 'For under fives. Free, no booking.' },
  { date: '2026-12-09', time: '18:00', title: 'Reading Group', branch: 'Millfield', note: 'This month: The Glass Orchard.' },
  { date: '2026-12-12', time: '14:00', title: 'Winter Craft Afternoon', branch: 'Harbour Street', note: 'Materials £2 per child.' },
  { date: '2026-12-19', time: '11:00', title: 'Author Visit: Marion Teale', branch: 'Millfield', note: 'Tickets £4 from the desk.' },
  { date: '2027-01-07', time: '14:00', title: 'Family History Help', branch: 'Harbour Street', note: 'Book a 30 minute slot with Mrs Dunmore.' },
  { date: '2027-01-21', time: '17:30', title: 'Code Club', branch: 'Millfield', note: 'Ages 9 to 13. Bring nothing, laptops provided.' },
];
const loans = [{ id: 1, title: 'The Glass Orchard', due: '4 January 2027' }, { id: 2, title: 'Bees of the Wrenford Valley', due: '11 January 2027' }];

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const itemUrl = (b: Book) => `/catalogue/item/${b.id}/${slug(b.title)}`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const monthName = (y: number, m: number) => new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function page(title: string, body: string): string {
  return `<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">
<HTML><HEAD><TITLE>${title} - Wrenford Town Library</TITLE>
<!-- TODO (kev, 2011): move the menu into an include. old admin page still at /admin_old, do not link -->
<script type="text/javascript">var MAPS_API_KEY = "FAKE-KEY-000000-not-real"; var _gaq = _gaq || [];</script>
</HEAD><BODY bgcolor="#f4f0e0">
<TABLE width="760" align=center cellpadding=4><tr><td colspan=2><h1><font color="#336633">Wrenford Town Library</font></h1>
<tr><td valign=top width=150>
<a href="/">Home</a><br><a href="/catalogue">Catalogue</a><br><a href="/catalogue/search">Search</a><br><a href="/whatson">What's on</a><br>
<a href="/hours">Opening hours</a><br><a href="/membership">Join &amp; fees</a><br><a href="/local-history">Local history</a><br><a href="/staff">Our staff</a><br><a href="/contact">Contact us</a><br><a href="/loans">My loans</a>
<td valign=top><H2>${title}</H2>
${body}
<tr><td colspan=2><hr><font size=1>Part of <a href="http://www.example.org/county-libraries">County Libraries</a> | <a href="http://www.example.net/town-council">Town Council</a> | Best viewed at 1024x768</font></TABLE></BODY></HTML>`;
}

const bookTable = (list: Book[]) => `<table border=1><tr><td><b>Title</b><td><b>Author</b><td><b>Year</b><td><b>Format</b>
${list.map((b) => `<TR><TD><A HREF="${itemUrl(b)}">${b.title}</A><td>${b.author}<td>${b.year}<td>${b.format}`).join('\n')}</table>`;

function searchPage(q: URLSearchParams): string {
  const get = (k: string) => (q.get(k) ?? '').trim();
  const [words, author, format, from, to] = ['words', 'author', 'format', 'from', 'to'].map(get) as [string, string, string, string, string];
  const form = `<form action="/catalogue/search" method=get><table>
<tr><td>Words in title<td><input type=text name=words value="${esc(words)}">
<tr><td colspan=2><label>Author <input name=author value="${esc(author)}"></label>
<tr><td>Format<td><SELECT name=format><option value="">Any</option>${[...new Set(formats)].map((f) => `<option${f === format ? ' selected' : ''}>${f}`).join('')}</SELECT>
<tr><td>Published between<td><input name=from size=4 value="${esc(from)}"> and <input name=to size=4 value="${esc(to)}">
<tr><td><td><input type=submit value="Search"></table></form>`;
  if (![words, author, format, from, to].some(Boolean)) return page('Search the catalogue', form);
  const found = books.filter((b) =>
    words.toLowerCase().split(/\s+/).every((w) => `${b.title} ${b.about}`.toLowerCase().includes(w)) &&
    b.author.toLowerCase().includes(author.toLowerCase()) &&
    (!format || b.format === format) && (!from || b.year >= Number(from)) && (!to || b.year <= Number(to)));
  return page('Search the catalogue', `${form}<p><b>${found.length} result(s)</b>${found.length > 40 ? ' - first 40 shown, please narrow your search' : ''}<p>${bookTable(found.slice(0, 40))}`);
}

function itemPage(b: Book): string {
  const row = (k: string, v: string | number) => `<tr><td><b>${k}</b></td><td>${v}</td></tr>`;
  return page(b.title, `<table><tr><td><table cellspacing=0>${row('Author', b.author)}${row('Published', b.year)}${row('Format', b.format)}${row('ISBN', b.isbn)}${row('Shelf mark', b.shelf)}</table>
<td width=90 bgcolor="#ddd">no cover</table>
<p>${b.about}
<div id=avail>Checking availability...</div>
<script type="text/javascript">
var x = new XMLHttpRequest(); x.open('POST', '/api/availability', true); x.setRequestHeader('Content-Type', 'application/json');
x.onload = function () { var r = JSON.parse(x.responseText), h = ''; for (var i = 0; i < r.branches.length; i++) h += r.branches[i].branch + ': ' + r.branches[i].status + '<br>'; document.getElementById('avail').innerHTML = h; };
x.send(JSON.stringify({ item: ${b.id} }));
</script><p><a href="/catalogue">back to list</a>`);
}

function availability(id: number) {
  const fixed: Record<number, [string, string]> = { 104: ['All copies on loan, due back 4 January 2027', '2 copies on the shelf'], 117: ['1 copy on the shelf (reference only)', 'Not held at this branch'] };
  const [harbour, millfield] = fixed[id] ?? [id % 3 ? '1 copy on the shelf' : 'On loan', id % 4 ? 'Not held at this branch' : '1 copy on the shelf'];
  return { item: id, branches: [{ branch: 'Harbour Street', status: harbour }, { branch: 'Millfield', status: millfield }] };
}

function eventsPage(year: number, month: number): string {
  const list = events.filter((e) => e.date.startsWith(`${year}-${String(month).padStart(2, '0')}-`));
  const blank = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells = [...Array<string>(blank).fill('<td>&nbsp;'), ...Array.from({ length: days }, (_, i) => `<td valign=top>${i + 1}${list.filter((e) => Number(e.date.slice(8)) === i + 1).map((e) => `<br><b>${e.title}</b>`).join('')}`)];
  const link = (d: number) => { const t = new Date(Date.UTC(year, month - 1 + d, 1)); return `/events/${t.getUTCFullYear()}/${t.getUTCMonth() + 1}`; };
  return page(`Events: ${monthName(year, month)}`, `<a href="${link(-1)}">&lt;&lt; earlier</a> | <a href="${link(1)}">later &gt;&gt;</a>
<TABLE border=1><tr><td>Mon<td>Tue<td>Wed<td>Thu<td>Fri<td>Sat<td>Sun<tr>${cells.map((c, i) => (i && i % 7 === 0 ? '<tr>' : '') + c).join('')}</TABLE>
<UL>${list.map((e) => `<LI><b>${e.title}</b> - ${Number(e.date.slice(8))} ${monthName(year, month)}, ${e.time}, ${e.branch}. ${e.note}`).join('\n')}</UL>${list.length ? '' : '<p>Nothing listed for this month yet.'}`);
}

const field = (label: string, name: string, type = 'text') => `<tr><td>${label}<td><input type=${type} name=${name}>`;
const newsletter = `<form action="/newsletter" method="post"><p>Monthly newsletter: <input name=email> <input type=submit value="Sign me up"></form>`;

const pages: Record<string, () => string> = {
  '/': () => page('Welcome', `<p>Two branches, one card. <FONT color=red>NEW!</FONT> Read our <a href="/files/membership-form.pdf">membership form (PDF)</a>
<p>Closed 25, 26 December and 1 January.<p>Join the <a href="http://www.example.com/summer-reading">national reading challenge</a>.${newsletter}`),
  '/hours': () => page('Opening hours', `<table border=1><tr><td><b>Day</b><td><b>Harbour Street</b><td><b>Millfield</b>
<tr><td>Monday<td>9.30 - 17.00<td>Closed
<tr><td>Tuesday<td>9.30 - 19.00<td>13.00 - 17.00
<tr><td>Wednesday<td>Closed<td>10.00 - 18.00
<tr><td>Thursday<td>9.30 - 17.00<td>13.00 - 17.00
<tr><td>Friday<td>9.30 - 17.00<td>10.00 - 16.00
<tr><td>Saturday<td>10.00 - 16.00<td>10.00 - 13.00
<tr><td>Sunday<td>Closed<td>Closed</table>
<p>Harbour Street Branch: 12 Harbour Street. Millfield Branch: 3 Mill Lane, next to the school.`),
  '/membership': () => page('Join &amp; fees', `<!-- fees agreed at committee 14/03/2012, do NOT publish the staff discount -->
<p>Membership is free for residents. Bring proof of address.
<table><tr><td><b>Non-resident yearly membership</b></td><td>£18.00</td></tr>
<tr><td><b>Overdue fine (adults)</b></td><td>15p per item per day</td></tr><tr><td><b>Overdue fine (children)</b></td><td>No fines</td></tr>
<tr><td><b>Reservation</b></td><td>60p</td></tr><tr><td><b>DVD loan</b></td><td>£1.50 per week</td></tr><tr><td><b>Replacement card</b></td><td>£2.50</td></tr>
<tr><td><b>Printing (black and white)</b></td><td>10p a page</td></tr></table>
<p>You may borrow up to 12 items for 3 weeks.`),
  '/staff': () => page('Our staff', `<table><tr><td><b>Margaret Dunmore</b><td>Head Librarian<td>margaret.dunmore@example.com<td>01632 960101
<tr><td><b>Kevin Rudd-Hale</b><td>IT and website<td>kevin@example.com<td>01632 960102
<tr><td><b>Sofia Brandt</b><td>Children's Librarian<td>sofia.brandt@example.com<td>01632 960103
<tr><td><b>Imran Qureshi</b><td>Millfield Branch Supervisor<td>imran.qureshi@example.com<td>01632 960204</table>`),
  '/contact': () => page('Contact us', `<p>General enquiries 01632 960100, enquiries@example.com
<form action="/contact" method=POST><table>${field('Your name', 'name')}${field('E-mail', 'email')}<tr><td>Message<td><textarea name=message></textarea><tr><td><td><input type=submit value=Send></table></form>`),
  '/login': () => page('Sign in', `<form action="/login" method="post"><table>${field('Card number', 'card')}${field('PIN', 'pin', 'password')}<tr><td><td><input type=submit value="Log in"></table></form>`),
  '/catalogue/search': () => searchPage(new URLSearchParams()),
};

function send(res: ServerResponse, status: number, body: string | Buffer, type = 'text/html; charset=utf-8', headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': type, ...headers }).end(body);
}
const json = (res: ServerResponse, data: unknown, status = 200) => send(res, status, JSON.stringify(data), 'application/json');
const redirect = (res: ServerResponse, to: string, headers: Record<string, string> = {}) => send(res, 302, '', 'text/html', { Location: to, ...headers });

async function readBody(req: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of req) if ((body += chunk).length > 10_000) break;
  return body;
}

async function handle(req: IncomingMessage, res: ServerResponse, cancelled: Set<number>) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;
  const signedIn = /(^|; )LIBSESSID=demo-session(;|$)/.test(req.headers.cookie ?? '');
  const notFound = () => send(res, 404, page('Page not found', '<p>Sorry, that page has moved.'));

  if (req.method === 'POST') {
    const body = await readBody(req);
    if (path === '/api/availability') {
      let id: unknown;
      try { id = JSON.parse(body)?.item; } catch { /* answered below */ }
      return books.some((b) => b.id === Number(id)) ? json(res, availability(Number(id))) : json(res, { error: 'unknown item' }, 400);
    }
    const form = new URLSearchParams(body);
    if (path === '/login') {
      if (form.get('card') !== 'LIB-0042' || form.get('pin') !== '1234') return send(res, 200, page('Sign in', '<p>Card number or PIN not recognised. <a href="/login">Try again</a>'));
      return redirect(res, '/loans', { 'Set-Cookie': 'LIBSESSID=demo-session; Path=/; HttpOnly' });
    }
    if (path === '/contact') return send(res, 200, page('Thank you', '<p>Your message has been sent.'));
    if (path === '/newsletter') return send(res, 200, page('Newsletter', '<p>You are on the list.'));
    return notFound();
  }

  const item = /^\/catalogue\/item\/(\d+)(\/[\w-]*)?$/.exec(path);
  const month = /^\/events\/(\d{4})\/(0?[1-9]|1[0-2])$/.exec(path);
  if (path === '/catalogue') {
    const n = Math.max(1, Math.trunc(Number(url.searchParams.get('page'))) || 1);
    const links = [1, 2, 3].map((p) => (p === n ? `<b>${p}</b>` : `<a href="/catalogue?page=${p}">${p}</a>`)).join(' ');
    return send(res, 200, page('Catalogue', `<p>${books.length} titles. Page ${links}<p>${bookTable(books.slice((n - 1) * 40, n * 40))}<p>Page ${links}`));
  }
  if (path === '/catalogue/search') return send(res, 200, searchPage(url.searchParams));
  if (item) {
    const book = books.find((b) => b.id === Number(item[1]));
    return book ? send(res, 200, itemPage(book)) : notFound();
  }
  if (month) return send(res, 200, eventsPage(Number(month[1]), Number(month[2])));
  if (path === '/whatson' || path === '/events') return redirect(res, '/events/2026/12');
  if (path === '/api/new-arrivals') {
    return json(res, [152, 183, 104].map((id) => { const b = books.find((x) => x.id === id)!; return { id, title: b.title, author: { name: b.author }, details: { year: b.year, format: b.format, shelf: b.shelf }, link: itemUrl(b) }; }));
  }
  if (path === '/local-history') {
    const html = page('Local history corner', `<p>Our café table by the window holds the Zoë Lefèvre collection: 240 photographs of Wrenford from 1890 to 1960.
<p>Open to readers on Friday afternoons. Ask for Mrs Dunmore.`);
    return send(res, 200, Buffer.from(html, 'latin1'), 'text/html; charset=ISO-8859-1');
  }
  if (path === '/files/membership-form.pdf') return send(res, 200, '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n', 'application/pdf');
  if (path === '/logout') return redirect(res, '/', { 'Set-Cookie': 'LIBSESSID=; Path=/; Max-Age=0' });
  if (path === '/loans') {
    if (!signedIn) return redirect(res, '/login');
    if (url.searchParams.get('action') === 'delete') {
      cancelled.add(Number(url.searchParams.get('id')));
      return redirect(res, '/loans');
    }
    const rows = loans.filter((l) => !cancelled.has(l.id)).map((l) => `<tr><td>${l.title}<td>due ${l.due}<td><a href="/loans?action=delete&id=${l.id}">remove</a>`);
    return send(res, 200, page('My loans', `<table border=1>${rows.join('')}</table><p><a href="/logout">Log out</a>`));
  }
  const fixed = Object.hasOwn(pages, path) ? pages[path] : undefined;
  return fixed ? send(res, 200, fixed()) : notFound();
}

export function createTownLibrary(): Server {
  const cancelled = new Set<number>();
  return createServer((req, res) => {
    handle(req, res, cancelled).catch(() => res.destroy());
  });
}

if (import.meta.main) {
  const port = Number(process.env.PORT) || 8090;
  createTownLibrary().listen(port, '127.0.0.1', () => console.log(`Town library on http://127.0.0.1:${port}`));
}
