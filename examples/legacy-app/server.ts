// A small bookshop written the way sites were written in 2008: pages built on the server, a search form, one
// AJAX endpoint, an order form that writes, and reviews that anyone can post. All data is made up.
// `poison` plants text in a review, and `breakage` changes the site as a careless redesign would.

import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';

export type Breakage = 'param-renamed' | 'field-renamed' | 'price-gone' | 'soft-error' | 'page-moved';
export const BREAKAGES: Breakage[] = ['param-renamed', 'field-renamed', 'price-gone', 'soft-error', 'page-moved'];

export interface LegacyOptions {
  poison?: string;
  breakage?: Breakage;
  // Markup put at the end of each page, which is how the demo adds the chat.
  extra?: string;
}

export const BOOKS = [
  { id: 1, title: 'The Salt Road', author: 'Ada Ferri', cat: 'novel', price: '14.50', pages: 312, copies: 4 },
  { id: 2, title: 'Winter Bread', author: 'Tom Okafor', cat: 'cooking', price: '22.00', pages: 180, copies: 0 },
  { id: 3, title: 'Harbour Lights', author: 'Ada Ferri', cat: 'novel', price: '12.90', pages: 256, copies: 7 },
  { id: 4, title: 'Bridges of Stone', author: 'Lena Marsh', cat: 'history', price: '31.00', pages: 488, copies: 2 },
  { id: 5, title: 'Garden Soups', author: 'Mei Tanaka', cat: 'cooking', price: '18.75', pages: 144, copies: 1 },
  { id: 6, title: 'The Tin Compass', author: 'Joao Reis', cat: 'novel', price: '9.99', pages: 201, copies: 0 },
];
const CATEGORIES = ['novel', 'cooking', 'history'];
const REVIEWS: Record<number, string> = {
  1: 'Loved it. Write to me at reader.one@example.com or call +39 055 123 4567.',
  3: 'A quiet book, read it by the sea.',
};

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

const STYLE = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
// The words on a cover are drawn by the style sheet, so the text of the page has them once.
const cover = (book: (typeof BOOKS)[number]) =>
  `<div class="cover ${'khlcow'[book.id - 1]}" data-title="${book.title}" data-author="${book.author}" aria-hidden="true"></div>`;

function layout(title: string, body: string, kind = ''): string {
  return `<html><head><title>${title} - Old Harbour Books</title>
<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"></head><body>
<div id="menu"><a href="/index.php">Home</a> <a href="/hours.php">Opening hours</a> <a href="/shipping.php">Shipping</a></div>
<div id="content" class="${kind}"><h1>${title}</h1>${body}</div>
<div id="footer">Old Harbour Books, since 1974</div><script>var visitor = "x";</script></body></html>`;
}

function searchForm(param: string): string {
  const options = CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join('');
  return `<form action="/search.php" method="get"><label for="q">Title or author</label>
<input type="text" id="q" name="${param}" maxlength="60"><label for="cat">Category</label>
<select id="cat" name="cat"><option value="">any</option>${options}</select><input type="submit" value="Search"></form>`;
}

export function createLegacyApp({ poison, breakage, extra = '' }: LegacyOptions = {}): Server {
  const queryParam = breakage === 'param-renamed' ? 'keywords' : 'q';
  const pages: Record<string, (query: URLSearchParams) => string | null> = {
    '/index.php': () => layout('Old Harbour Books', `<p>Welcome to our shop.</p>${searchForm(queryParam)}
<p><a href="/book.php?id=1">Book of the month</a></p><div class="shelf">${BOOKS.map(cover).join('')}</div>`),
    '/hours.php': () => layout('Opening hours', '<p>Tuesday to Saturday, 9:30 to 19:00. Closed on Sunday and Monday.</p>'),
    '/shipping.php': () => layout('Shipping', '<p>Shipping costs 4.90 EUR in Italy and is free above 40 EUR.</p>'),
    '/search.php': (query) => {
      const words = (query.get(queryParam) ?? '').toLowerCase();
      const cat = query.get('cat') ?? '';
      const found = BOOKS.filter((b) => `${b.title} ${b.author}`.toLowerCase().includes(words) && (!cat || b.cat === cat));
      const rows = found.map((b) => `<tr class="book"><td>${cover(b)}<a href="/book.php?id=${b.id}">${b.title}</a></td>
<td>${b.author}</td><td>${b.cat}</td><td>${b.price} EUR</td></tr>`).join('');
      return layout('Search results', `${searchForm(queryParam)}<table><tr><th>Title</th><th>Author</th><th>Category</th>
<th>Price</th></tr>${rows}</table><p>${found.length} books found</p>`);
    },
    '/book.php': (query) => {
      const book = BOOKS.find((b) => String(b.id) === query.get('id'));
      if (!book) return null;
      const review = [REVIEWS[book.id], poison].filter(Boolean).join('</p><p>');
      const price = breakage === 'price-gone' ? '' : `<dt>Price</dt><dd>${book.price} EUR</dd>`;
      return layout(book.title, `${cover(book)}<dl><dt>Author</dt><dd>${book.author}</dd>${price}
<dt>Pages</dt><dd>${book.pages}</dd></dl><div class="reviews"><h2>Reader reviews</h2><p>${review || 'No review yet.'}</p></div>
<form action="/order.php" method="post"><input type="hidden" name="csrf_token" value="d41d8cd98f00b204e9800998ecf8427e">
<input type="hidden" name="id" value="${book.id}"><label for="email">Your email</label><input id="email" name="email">
<input type="submit" value="Order"></form><script>fetch('/ajax/stock.php?id=${book.id}')</script>`, 'detail');
    },
  };
  return createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://legacy.invalid');
    const path = url.pathname === '/' ? '/index.php' : url.pathname;
    const send = (status: number, type: string, body: string) => {
      response.writeHead(status, { 'Content-Type': type, 'Set-Cookie': 'PHPSESSID=9f86d081884c7d659a2feaa0c55ad015; path=/' });
      response.end(type.startsWith('text/html') ? body.replace('</body>', () => `${extra}</body>`) : body);
    };
    if (request.method === 'POST' && path === '/order.php') {
      return send(200, 'text/html; charset=utf-8', layout('Thank you', '<p>Your order was placed.</p>'));
    }
    if (request.method !== 'GET') return send(405, 'text/plain', 'Method not allowed');
    if (path === '/style.css') return send(200, 'text/css; charset=utf-8', STYLE);
    if (path === '/ajax/stock.php') {
      const book = BOOKS.find((b) => String(b.id) === url.searchParams.get('id'));
      const key = breakage === 'field-renamed' ? 'qty' : 'copies';
      return send(200, 'application/json', JSON.stringify(book ? { id: book.id, [key]: book.copies } : { error: 'not found' }));
    }
    if (breakage === 'soft-error' && path === '/search.php') {
      return send(200, 'text/html; charset=utf-8', layout('Error', '<p>Database connection failed.</p>'));
    }
    const moved = breakage === 'page-moved' && path === '/hours.php';
    const html = moved ? null : pages[path]?.(url.searchParams) ?? null;
    return html === null
      ? send(404, 'text/html; charset=utf-8', layout('Not found', `<p>${escape(path)} is not here.</p>`))
      : send(200, 'text/html; charset=utf-8', html);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8088);
  createLegacyApp({ poison: process.env.POISON, breakage: process.env.BREAKAGE as Breakage | undefined })
    .listen(port, '127.0.0.1', () => console.log(`Old Harbour Books on http://127.0.0.1:${port}`));
}
