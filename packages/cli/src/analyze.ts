// Finds the endpoints of a recording: addresses that differ only by a number or by a title are one endpoint, a query
// argument seen or offered by a form is a parameter, and a form that posts is an action that writes.

import { attr, baseOf, childrenOf, elementsOf, isSecretName, MAX_RESULT_CHARACTERS, readPage, withoutSession } from '@legacy2mcp/runtime';
import { parse } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';
import type { Recording } from './recording.ts';

type Element = DefaultTreeAdapterMap['element'];

export interface Param { name: string; in: 'query' | 'path'; values: string[]; label?: string; options?: string[]; maxLength?: number; typed: boolean; always: boolean }
export interface Endpoint {
  method: string;
  path: string;
  kind: 'html' | 'json';
  params: Param[];
  // Arguments that choose the page of a site with one script, as view=news, and those a form sends hidden.
  fixed: Record<string, string>;
  example: Record<string, string>;
  // What each page seen was called, which tells what a number in its address means.
  pages: { given: Record<string, string>; title: string }[];
  // Some page seen is longer than one result.
  long: boolean;
  // Titles of the pages seen, and the row and column labels all of them share.
  titles: string[];
  labels: string[];
  bodyFields: string[];
  bodyIds: Record<string, string>;
  bodyType?: 'json' | 'form';
}

export const textOf = (node: DefaultTreeAdapterMap['node']): string => (
  'value' in node ? node.value : childrenOf(node).map(textOf).join('')
).replace(/\s+/g, ' ').trim();

/** The labels of an old page's data: its table headings and the terms of its definition lists. */
export const labelsOf = (document: DefaultTreeAdapterMap['document']): string[] => [...new Set([...elementsOf(document)]
  .filter((element) => ['th', 'dt'].includes(element.tagName)).map((element) => textOf(element).replace(/:$/, '')).filter(Boolean))];

interface Form { method: string; path: string; fields: { name: string; label?: string; options?: string[]; maxLength?: number; typed: boolean; hidden: boolean }[] }

const isField = (element: Element) => ['input', 'select', 'textarea'].includes(element.tagName);

/** The words a visitor reads just before each field, which is how old forms name them: a table cell or a label around. */
function textBeforeFields(form: Element): Map<Element, string> {
  const before = new Map<Element, string>();
  let words = '';
  let last = '';
  const walk = (node: DefaultTreeAdapterMap['node']) => {
    if ('value' in node) { words += node.value; return; }
    if (!('tagName' in node) || !isField(node)) { childrenOf(node).forEach(walk); return; }
    const text = words.replace(/\s+/g, ' ').trim().replace(/:$/, '');
    // "Published between [ ] and [ ]": the second field needs the words of the first.
    last = /^\p{L}{1,3}$/u.test(text) && last ? `${last} … ${text}` : text;
    before.set(node, last);
    words = '';
  };
  childrenOf(form).forEach(walk);
  return before;
}

function formsOf(document: DefaultTreeAdapterMap['document'], origin: string, pagePath: string): Form[] {
  const base = baseOf(document, origin + pagePath);
  return [...elementsOf(document)].filter((element) => element.tagName === 'form').flatMap((form) => {
    const action = URL.parse(attr(form, 'action') ?? '', base);
    if (action?.origin !== origin) return [];
    const inside = [...elementsOf(form)];
    // ASP.NET wraps each page in a form that posts to itself. It says nothing of what the page can do.
    if (inside.some((element) => attr(element, 'name') === '__VIEWSTATE')) return [];
    const before = textBeforeFields(form);
    const labelFor = (field: Element) => {
      const id = attr(field, 'id');
      const label = id && inside.find((element) => element.tagName === 'label' && attr(element, 'for') === id);
      return (label ? textOf(label) : attr(field, 'placeholder') ?? attr(field, 'title') ?? before.get(field)) || undefined;
    };
    const fields = inside.filter(isField).flatMap((field) => {
      const name = attr(field, 'name');
      const type = (attr(field, 'type') ?? 'text').toLowerCase();
      if (!name || isSecretName(name) || ['submit', 'button', 'image', 'reset', 'password', 'file'].includes(type)) return [];
      const options = [...elementsOf(field)].filter((o) => o.tagName === 'option').map((o) => attr(o, 'value') ?? textOf(o)).filter(Boolean);
      const maxLength = Number(attr(field, 'maxlength'));
      return [{
        name, label: labelFor(field), typed: field.tagName !== 'select' && type !== 'hidden', hidden: type === 'hidden',
        ...(options.length ? { options } : {}), ...(maxLength > 0 ? { maxLength } : {}),
      }];
    });
    return [{ method: (attr(form, 'method') ?? 'get').toUpperCase(), path: action.pathname, fields }];
  });
}

// /book/12 and /book/7 are one endpoint, /book/{id}, and /events/2026/12 is a month, /events/{year}/{month}.
function numbered(path: string): { path: string; slots: Record<string, string> } {
  const slots: Record<string, string> = {};
  const segments = path.split('/');
  const templated = segments.map((segment, index) => {
    if (!/^\d+$/.test(segment)) return segment;
    const isYear = (text = '') => /^(?:19|20)\d\d$/.test(text);
    const isMonth = (text = '') => /^(?:0?[1-9]|1[0-2])$/.test(text);
    const name = isYear(segment) && isMonth(segments[index + 1]) ? 'year'
      : isYear(segments[index - 1]) && isMonth(segment) ? 'month'
        : 'id' in slots ? `id${Object.keys(slots).length + 1}` : 'id';
    slots[name] = segment;
    return `{${name}}`;
  }).join('/');
  return { path: templated, slots };
}

// /item/12/the-salt-road and /item/7/winter-bread are one endpoint too, and so are many pages of one folder, such as
// the posts of a blog. A few pages under one number, as /item/12/reviews and /item/12/details, stay apart.
const PAGES_OF_ONE_FOLDER = 6;
const TITLES_AFTER_NUMBERS = 3;

function templates(paths: string[]): (path: string) => { path: string; slots: Record<string, string> } {
  const siblings = new Map<string, Set<string>>();
  const underOneNumber = new Map<string, Set<string>>();
  const parts = (path: string) => { const at = path.lastIndexOf('/'); return [path.slice(0, at), path.slice(at + 1)] as const; };
  const add = (map: Map<string, Set<string>>, key: string, value: string) => map.set(key, (map.get(key) ?? new Set()).add(value));
  for (const path of paths) {
    const [folder, last] = parts(numbered(path).path);
    if (!folder || !last || last.startsWith('{')) continue;
    add(siblings, folder, last);
    add(underOneNumber, parts(path)[0], last);
  }
  const titled = (path: string) => {
    const [folder, last] = parts(numbered(path).path);
    const found = siblings.get(folder);
    if (!found || !last || last.startsWith('{')) return false;
    if (!folder.endsWith('}')) return found.size >= PAGES_OF_ONE_FOLDER;
    return found.size >= TITLES_AFTER_NUMBERS
      && paths.every((other) => parts(numbered(other).path)[0] !== folder || (underOneNumber.get(parts(other)[0])?.size ?? 0) <= 1);
  };
  return (path) => {
    const known = numbered(path);
    if (!titled(path)) return known;
    const [folder, last] = parts(known.path);
    return { path: `${folder}/{name}`, slots: { ...known.slots, name: last } };
  };
}

const hasPassword = (document: DefaultTreeAdapterMap['document']) => [...elementsOf(document)]
  .some((element) => element.tagName === 'input' && attr(element, 'type')?.toLowerCase() === 'password');

// A site with one script chooses the page with an argument: index.php?option=com_content&view=article&id=3. Its values
// are words, few, and the other arguments depend on it, so each value is an endpoint of its own.
export const CHOOSES = /^(?:option|view|action|act|do|op|mod|module|page|p|route|controller|task|cmd|section|sec|name|file|content|go|pg|show)$/i;
const CHOICES = 12;

function choosers(exchanges: Recording['exchanges']): Map<string, string[]> {
  return new Map([...Map.groupBy(exchanges, (exchange) => exchange.path)].map(([path, all]) => {
    const names = [...new Set(all.flatMap(({ query }) => Object.keys(query)))].filter((name) => {
      const values = new Set(all.flatMap(({ query }) => (query[name] ? [query[name]] : [])));
      return CHOOSES.test(name) && values.size > 0 && values.size <= CHOICES && [...values].every((value) => /^[a-z][\w./-]*$/i.test(value));
    });
    const others = all.some(({ query }) => Object.keys(query).some((name) => !names.includes(name)));
    return [path, others || names.length > 1 ? names : []];
  }));
}

/** The links most pages repeat, when they are so many that they would crowd out what a page says. */
const MENU_LINKS = 20;

export function menuOf(recording: Recording): string[] {
  const pages = recording.exchanges.filter((exchange) => exchange.status === 200 && exchange.kind === 'html');
  const counts = new Map<string, number>();
  for (const page of new Map(pages.map((exchange) => [exchange.body, exchange])).values()) {
    const document = parse(page.body);
    const base = baseOf(document, recording.origin + page.path);
    const links = [...elementsOf(document)].filter((element) => element.tagName === 'a')
      .flatMap((element) => URL.parse(attr(element, 'href') ?? '', base) ?? []).filter((url) => url.origin === recording.origin)
      .map((url) => withoutSession(url.href).slice(recording.origin.length));
    for (const link of new Set(links)) counts.set(link, (counts.get(link) ?? 0) + 1);
  }
  const repeated = [...counts].filter(([, count]) => count > 3 && count > pages.length / 2).map(([link]) => link);
  return repeated.length >= MENU_LINKS ? repeated.slice(0, 500) : [];
}

export function analyze(recording: Recording): Endpoint[] {
  const endpoints = new Map<string, Endpoint & { seen: number }>();
  const at = (method: string, path: string, kind: 'html' | 'json', fixed: Record<string, string> = {}) => {
    const key = `${method} ${path} ${JSON.stringify(fixed)}`;
    const found = endpoints.get(key) ?? { method, path, kind, params: [], fixed, example: {}, pages: [], long: false, titles: [], labels: [], bodyFields: [], bodyIds: {}, seen: 0 };
    endpoints.set(key, found);
    return found;
  };
  const paramOf = (endpoint: Endpoint, name: string, where: Param['in']): Param => {
    const known = endpoint.params.find((param) => param.name === name);
    if (known) return known;
    const param: Param = { name, in: where, values: [], typed: false, always: true };
    endpoint.params.push(param);
    return param;
  };
  const forms: Form[] = [];
  const answered = recording.exchanges.filter((exchange) => exchange.status === 200);
  const chooses = choosers(answered.filter((exchange) => exchange.method === 'GET'));
  const template = templates(answered.map((exchange) => exchange.path));
  const documents = new Map(answered.filter((exchange) => exchange.kind === 'html').map((exchange) => [exchange, parse(exchange.body)]));
  // What most pages repeat, such as the site's name as a heading or a sign in box, says nothing about one page.
  const onMostPages = (count: number) => documents.size > 2 && count > documents.size / 2;
  const headingsOf = (document: DefaultTreeAdapterMap['document']) => ['h1', 'h2', 'title']
    .flatMap((tag) => [...elementsOf(document)].filter((element) => element.tagName === tag).slice(0, 1).map(textOf)).filter(Boolean);
  const headingCounts = Map.groupBy([...documents.values()].flatMap((document) => [...new Set(headingsOf(document))]), (heading) => heading);
  const passwordPages = [...documents.values()].filter(hasPassword).length;

  for (const exchange of answered) {
    const document = documents.get(exchange);
    if (document) forms.push(...formsOf(document, recording.origin, exchange.path));
    // A sign in page is of no use to a visitor's model, and a password never belongs in a chat.
    if (document && hasPassword(document) && !onMostPages(passwordPages)) continue;
    const { path, slots } = template(exchange.path);
    const names = exchange.method === 'GET' ? chooses.get(exchange.path) ?? [] : [];
    const sent = Object.entries(exchange.query).filter(([, value]) => value !== '');
    const endpoint = at(exchange.method, path, exchange.kind, Object.fromEntries(sent.filter(([name]) => names.includes(name)).sort()));
    endpoint.seen += 1;
    endpoint.bodyFields = [...new Set([...endpoint.bodyFields, ...exchange.bodyFields])];
    endpoint.bodyIds = { ...endpoint.bodyIds, ...exchange.bodyIds };
    endpoint.bodyType ??= exchange.bodyType;
    const given = { ...slots, ...Object.fromEntries(sent.filter(([name]) => !names.includes(name))) };
    for (const [name, value] of Object.entries(given)) {
      const param = paramOf(endpoint, name, name in slots ? 'path' : 'query');
      if (endpoint.seen > 1 && !param.values.length) param.always = false;
      if (!param.values.includes(value)) param.values.push(value);
    }
    for (const param of endpoint.params) if (!(param.name in given)) param.always = false;
    if (Object.keys(given).length > Object.keys(endpoint.example).length) endpoint.example = given;
    if (!document) {
      const data: unknown = JSON.parse(exchange.body);
      const first: unknown = Array.isArray(data) ? data[0] : data;
      const keys = first && typeof first === 'object' ? Object.keys(first) : [];
      endpoint.labels = endpoint.seen === 1 ? keys : endpoint.labels.filter((label) => keys.includes(label));
    } else {
      const heading = headingsOf(document).find((text) => !onMostPages(headingCounts.get(text)?.length ?? 0));
      if (heading) {
        endpoint.titles.push(heading);
        endpoint.pages.push({ given, title: heading });
      }
      endpoint.long ||= readPage(exchange.body, recording.origin + exchange.path).text.length > MAX_RESULT_CHARACTERS;
      const labels = labelsOf(document);
      endpoint.labels = endpoint.seen === 1 ? labels : endpoint.labels.filter((label) => labels.includes(label));
    }
  }
  for (const form of forms) {
    // A search form nobody sent tells the parameters but not the answer, so it needs a recorded answer.
    const has = (name: string) => form.fields.some((field) => field.name === name);
    const here = [...endpoints.values()].filter((e) => e.method === 'GET' && e.path === form.path && Object.keys(e.fixed).every(has));
    const asked = here.find((e) => form.fields.some((field) => field.typed && e.params.some((param) => param.name === field.name))) ?? (here.length === 1 ? here[0] : undefined);
    if (form.method === 'GET' && !asked) continue;
    const endpoint = form.method === 'GET' ? asked! : at(form.method, form.path, 'html');
    if (form.method !== 'GET') {
      endpoint.bodyFields = [...new Set([...endpoint.bodyFields, ...form.fields.map((field) => field.name)])];
      continue;
    }
    for (const field of form.fields) {
      if (field.name in endpoint.fixed) continue;
      const known = endpoint.params.some((param) => param.name === field.name);
      const param = paramOf(endpoint, field.name, 'query');
      if (!known) param.always = false;
      const [value] = param.values;
      if (field.hidden && known && param.always && value && param.values.length === 1 && form.fields.some((other) => other.typed)) {
        endpoint.fixed[field.name] = value;
        delete endpoint.example[field.name];
        endpoint.params = endpoint.params.filter((other) => other !== param);
        continue;
      }
      // Hidden and never sent with a value: nothing to tell a model about it.
      if (field.hidden && !known) { endpoint.params = endpoint.params.filter((other) => other !== param); continue; }
      Object.assign(param, { label: field.label, typed: field.typed, options: field.options, maxLength: field.maxLength });
    }
  }
  return [...endpoints.values()].map(({ seen: _seen, ...endpoint }) => endpoint);
}
