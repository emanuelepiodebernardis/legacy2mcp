// Writes the first version of the file the owner reviews. `endpoint` makes one tool for each address, as traffic to MCP
// generators do. `task` shapes them around what a visitor asks: pages with no arguments become one tool, and each
// description says what comes back and which tool to call before it. Nothing is approved here.

import type { ParamSpec, SiteSpec, ToolSpec } from '@legacy2mcp/runtime';
import { siteSchema } from '@legacy2mcp/runtime';
import { CHOOSES } from './analyze.ts';
import type { Endpoint, Param } from './analyze.ts';

export type Shape = 'task' | 'endpoint';

function wordsOf({ path, fixed }: Pick<Endpoint, 'path' | 'fixed'>): string[] {
  const script = (path.split('/').filter((s) => s && !s.startsWith('{')).at(-1) ?? 'home').replace(/\.\w+$/, '');
  const chosen = Object.entries(fixed).filter(([name]) => CHOOSES.test(name)).map(([, value]) => value.replace(/^com_|\.\w+$/g, ''));
  const words = (chosen.length && /^(?:index|default|main|home)$/i.test(script) ? chosen : [script, ...chosen]).join('_')
    .normalize('NFD').replace(/\p{M}/gu, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.length ? words.slice(0, 6) : ['page'];
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const isInteger = (param: Param) => param.values.length > 0 && param.values.every((v) => /^(?:0|[1-9]\d{0,8})$/.test(v)) && !param.typed;
// A value only the site knows, which a visitor cannot say.
const isKey = (param: Param) => param.always && !param.typed && !param.options && !['year', 'month'].includes(param.name);
const isSearch = (endpoint: Endpoint) => endpoint.params.some((param) => param.typed);

function nameOf(endpoint: Endpoint): string {
  const words = wordsOf(endpoint);
  if (isSearch(endpoint)) return ['search', ...words.filter((word) => word !== 'search')].concat(words.length === 1 && words[0] === 'search' ? ['site'] : []).join('_');
  return ['get', ...words].join('_');
}

/** What each value opens, "12 is "Opening hours"", when the pages seen tell it. */
function meanings(endpoint: Endpoint, param: Param): string {
  const titles = Map.groupBy(endpoint.pages.filter(({ given }) => given[param.name]), ({ given }) => given[param.name] ?? '');
  const known = [...titles].map(([value, pages]) => [value, [...new Set(pages.map((page) => page.title))]] as const);
  if (known.length < 2 || known.some(([, names]) => names.length > 1) || new Set(known.map(([, names]) => names[0])).size < 2) return '';
  let text = '';
  for (const [value, [name = '']] of known) {
    const next = `${text ? `${text}; ` : ''}${value} is "${name}"`;
    if (next.length > 220) break;
    text = next;
  }
  return text;
}

function paramSpec(param: Param, search?: string, meaning = ''): ParamSpec {
  const what = param.label ? capital(param.label) : `The ${param.name}`;
  const source = param.typed || param.options ? '' : (isKey(param) && search ? `, written as in the links ${search} returns` : '')
    + (meaning ? `: ${meaning}` : param.values[0] ? `, such as ${param.values[0]}` : '');
  const hint = param.options ? '. Leave it out unless the visitor named one' : param.typed ? '. Use few words, as the site matches them as written' : '';
  return {
    name: param.name, in: param.in, type: isInteger(param) ? 'integer' : 'string',
    description: `${what}${source}${hint}.`,
    required: param.in === 'path' || (param.always && !param.options && !param.typed),
    ...(param.options ? { enum: param.options } : isInteger(param) ? {} : { maxLength: param.maxLength ?? 100 }),
  };
}

function toolOf(endpoint: Endpoint, shape: Shape, search?: string): ToolSpec {
  const write = endpoint.method !== 'GET';
  const subject = wordsOf(endpoint).join(' ');
  const name = write ? `submit_${wordsOf(endpoint).join('_')}` : nameOf(endpoint);
  const returns = endpoint.labels.length ? ` Returns: ${endpoint.labels.join(', ')}.` : '';
  const description = write
    ? `Sends the ${subject} form with ${endpoint.bodyFields.join(', ')}. It changes data, so this version does not serve it.${endpoint.kind === 'json' ? ' If you know that it only reads, set "write": false and "ownerSaysReadOnly": true.' : ''}`
    : shape === 'endpoint' ? `GET ${endpoint.path}${Object.keys(endpoint.fixed).length ? `?${new URLSearchParams(endpoint.fixed)}` : ''}`
      : isSearch(endpoint) ? `Search the site.${returns}${endpoint.params.length > 1 ? ' A result has to match every field you fill, so fill as few as you can.' : ''} Each result links to its page. If nothing matches, try fewer or other words.`
        : endpoint.kind === 'json' ? `Read the current ${subject} data.${returns}`
          : endpoint.params.some(isKey) ? `Read one ${subject} page.${returns}${search ? ` Call ${search} first to find it.` : ''}`
            : `Read the ${subject} page.${returns}`;
  // A POST that answers with data can be one that only reads, so the owner finds it ready to be allowed.
  const body = write && endpoint.kind === 'json' ? endpoint.bodyType : undefined;
  return {
    name, title: capital(name.replaceAll('_', ' ')).slice(0, 80), description: description.slice(0, 600), approved: false, write, ownerSaysReadOnly: false,
    request: { method: write ? 'POST' : 'GET', path: endpoint.path, fixed: write ? {} : endpoint.fixed, ...(body ? { body } : {}) },
    params: body ? endpoint.bodyFields.map((field) => ({
      name: field, in: 'body', type: endpoint.bodyIds[field] ? 'integer' : 'string', description: `The ${field}${search ? `, as in the links ${search} returns` : ''}.`, required: true,
      ...(endpoint.bodyIds[field] ? {} : { maxLength: 100 }),
    })) : write ? [] : endpoint.params.map((param) => (shape === 'task' ? paramSpec(param, search, search ? '' : meanings(endpoint, param))
      : { ...paramSpec(param), description: param.name })),
    response: endpoint.kind, long: endpoint.long, example: write ? (body ? endpoint.bodyIds : {}) : endpoint.example,
  };
}

export function propose(origin: string, title: string, endpoints: Endpoint[], shape: Shape = 'task', more: { charset?: string; menu?: string[] } = {}): SiteSpec {
  const isPlain = (e: Endpoint) => e.method === 'GET' && e.kind === 'html' && !e.params.length && !Object.keys(e.fixed).length && /^\/[^/{}%]+$/.test(e.path);
  const plain = shape === 'task' ? endpoints.filter(isPlain) : [];
  const grouped = plain.length > 1 ? plain : [];
  const rest = endpoints.filter((endpoint) => !grouped.includes(endpoint) && endpoint.path !== '/');
  const searchEndpoint = rest.find((endpoint) => endpoint.method === 'GET' && isSearch(endpoint));
  const search = searchEndpoint && nameOf(searchEndpoint);
  const tools = rest.map((endpoint) => toolOf(endpoint, shape, endpoint === searchEndpoint ? undefined : search));
  if (grouped.length) {
    const about = grouped.map((page) => `${page.path.slice(1)} is "${page.titles[0] ?? page.path}"`).join('; ');
    tools.push({
      name: 'read_page', title: 'Read page', description: `Read one of the site's information pages: ${about}.`.slice(0, 600),
      approved: false, write: false, ownerSaysReadOnly: false, long: grouped.some((page) => page.long), request: { method: 'GET', path: '/{page}', fixed: {} },
      params: [{ name: 'page', in: 'path', type: 'string', description: 'The page to read.', required: true, enum: grouped.map((page) => page.path.slice(1)) }],
      response: 'html', example: { page: grouped[0]?.path.slice(1) ?? '' },
    });
  }
  const taken = new Map<string, number>();
  for (const tool of tools) {
    const times = (taken.get(tool.name) ?? 0) + 1;
    taken.set(tool.name, times);
    if (times > 1) tool.name = `${tool.name}_${times}`;
  }
  return siteSchema.parse({ version: 1, origin, title, publicContacts: [], ...more, tools });
}
