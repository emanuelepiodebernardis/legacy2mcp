// The file the owner reviews: which addresses of the site become tools, and with which arguments. The server reads
// nothing else, so a tool that is not in this file, or that the owner did not approve, does not exist for a model.

import { z } from 'zod';

const paramSchema = z.object({
  name: z.string().min(1).max(80),
  in: z.enum(['query', 'path', 'body']),
  type: z.enum(['string', 'integer']),
  description: z.string().max(300),
  required: z.boolean(),
  enum: z.array(z.string().max(120)).min(1).max(100).optional(),
  maxLength: z.number().int().positive().max(1000).optional(),
}).strict();

const toolSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/, 'a verb and a noun in snake case, such as search_books').max(64),
  title: z.string().min(1).max(80),
  description: z.string().min(1).max(600),
  approved: z.boolean(),
  // A tool that changes data is listed so the owner sees it, and never served by this version.
  write: z.boolean(),
  // Only the owner knows that a POST changes nothing, as when a page loads its data with one. `propose` never sets it.
  ownerSaysReadOnly: z.boolean().default(false),
  request: z.object({
    method: z.enum(['GET', 'POST']), path: z.string().startsWith('/').max(500),
    // Sent as they are on every call, such as the page of a site with one script: index.php?view=news.
    fixed: z.record(z.string(), z.string().max(200)).default({}),
    body: z.enum(['json', 'form']).optional(),
  }).strict(),
  params: z.array(paramSchema).max(20),
  response: z.enum(['html', 'json']),
  // A page longer than one result, which the model reads in parts.
  long: z.boolean().default(false),
  // Arguments seen in the recording, which the drift check calls the tool with.
  example: z.record(z.string(), z.string().max(300)),
}).strict().superRefine((tool, context) => {
  const problem = (message: string) => context.addIssue({ code: 'custom', message: `${tool.name}: ${message}` });
  if (/^\/[/\\]/.test(tool.request.path) || /[\\?#]/.test(tool.request.path)) problem('the path must stay on the site and hold no query');
  if (tool.request.method !== 'GET' && !tool.write && !tool.ownerSaysReadOnly) problem('only a GET request can be read only, unless you set "ownerSaysReadOnly": true');
  if (tool.params.some((param) => param.in === 'body') && !tool.request.body) problem('a parameter in the body needs the body\'s format');
  if (tool.request.method === 'GET' && tool.request.body) problem('a GET request has no body');
  if (tool.params.some((param) => param.name in tool.request.fixed)) problem('a fixed value is not a parameter');
  if (tool.long && tool.params.some((param) => param.name === 'read_from')) problem('read_from is taken by long pages');
  const slots = [...tool.request.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
  const inPath = tool.params.filter((param) => param.in === 'path');
  if (slots.length !== inPath.length || inPath.some((param) => !slots.includes(param.name) || !param.required)) {
    problem('each {slot} of the path needs one required path parameter');
  }
  if (new Set(tool.params.map((param) => param.name)).size !== tool.params.length) problem('two parameters share a name');
});

export const siteSchema = z.object({
  version: z.literal(1),
  origin: z.url({ protocol: /^https?$/ }).refine((value) => new URL(value).origin === value, 'an origin, with no path'),
  title: z.string().min(1).max(100),
  // The charset of the site's pages, in which it reads what a visitor types.
  charset: z.string().default('utf-8').refine((label) => { try { return Boolean(new TextDecoder(label)); } catch { return false; } }, 'a charset, such as windows-1252'),
  // Links that every page repeats, such as its menu. Results leave them out.
  menu: z.array(z.string()).max(500).default([]),
  // Addresses of the owner that a result may show. Every other email address and phone number is masked.
  publicContacts: z.array(z.string()).default([]),
  // Class names or ids of the parts of a page that strangers write, beside the usual ones such as "reviews".
  visitorContent: z.array(z.string().min(1).max(80)).default([]),
  // Off, a model never reads those parts. On, it reads them without numbers and addresses.
  serveVisitorContent: z.boolean().default(false),
  tools: z.array(toolSchema).max(60),
}).strict().refine((site) => new Set(site.tools.map((tool) => tool.name)).size === site.tools.length, 'two tools share a name');

export type SiteSpec = z.infer<typeof siteSchema>;
export type ToolSpec = SiteSpec['tools'][number];
export type ParamSpec = ToolSpec['params'][number];

export const servedTools = (site: SiteSpec): ToolSpec[] => site.tools.filter((tool) => tool.approved && !tool.write);
