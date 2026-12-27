// The MCP server of a site: stateless Streamable HTTP, with the approved read only tools, plus the Server Card and the
// AI Catalog (SEP-2127) that let a client find it. A web page calls it from the visitor's browser, so it answers only
// the origins the owner lists, and it limits each visitor's address.

import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { isIPv6 } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { callSite, gentle, SiteError } from './callSite.ts';
import type { Arguments, SiteFetch } from './callSite.ts';
import { servedTools } from './spec.ts';
import type { ParamSpec, SiteSpec } from './spec.ts';

// One question takes four or five requests: the handshake, the list and the calls. Visitors of one office or phone
// network share an address, so this leaves room for a few of them.
const REQUESTS_PER_MINUTE = 240;
const MAX_VISITORS = 10_000;
const MAX_REQUEST_BYTES = 16_384;

export interface ServeOptions {
  // The address visitors reach this server at, such as https://mcp.shop.example.
  publicUrl: string;
  // The pages allowed to call it. The site's own origin always is.
  allowedOrigins?: string[];
  // The header the owner's own proxy overwrites with the visitor's address. Without it, the socket's address counts.
  addressHeader?: string;
  // The requests one address may send in a minute. `verify` asks every question from one address and lifts it.
  requestsPerMinute?: number;
  fetch?: SiteFetch;
}

function argumentSchema(param: ParamSpec): z.ZodType {
  let schema: z.ZodType = param.type === 'integer' ? z.number().int().min(0).max(2_147_483_647)
    : param.enum ? z.enum(param.enum as [string, ...string[]]) : z.string().max(param.maxLength ?? 200);
  schema = schema.describe(param.description);
  return param.required ? schema : schema.optional();
}

export function mcpServerOf(site: SiteSpec, send?: SiteFetch): McpServer {
  const server = new McpServer({ name: site.title, version: '1.0.0' });
  for (const tool of servedTools(site)) {
    server.registerTool(tool.name, {
      title: tool.title,
      description: tool.description,
      inputSchema: {
        ...Object.fromEntries(tool.params.map((param) => [param.name, argumentSchema(param)])),
        ...(tool.long ? { read_from: z.number().int().min(0).max(2_000_000).optional().describe('Only to go on with a long page: the number its note gave.') } : {}),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, async (args: Record<string, unknown>) => {
      try {
        return { content: [{ type: 'text', text: await callSite(site, tool, args as Arguments, send) }] };
      } catch (error) {
        const message = error instanceof SiteError ? error.message : 'the tool failed';
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    });
  }
  return server;
}

/** The address a visitor counts under. An IPv6 visitor holds a whole /64 network, so its first half counts. */
export function visitorKey(address: string): string {
  if (!isIPv6(address)) return address;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return mapped;
  const [head = '', tail] = address.split('%')[0]!.split('::');
  const groups = head.split(':').filter(Boolean);
  const after = tail?.split(':').filter(Boolean) ?? [];
  const full = tail === undefined ? groups : [...groups, ...Array.from({ length: Math.max(0, 8 - groups.length - after.length) }, () => '0'), ...after];
  return full.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(':');
}

function rateLimiter(limit: number): (visitor: string) => boolean {
  let windowEnds = 0;
  let counts = new Map<string, number>();
  return (visitor) => {
    const now = Date.now();
    if (now >= windowEnds || counts.size >= MAX_VISITORS) {
      windowEnds = now + 60_000;
      counts = new Map();
    }
    const count = (counts.get(visitor) ?? 0) + 1;
    counts.set(visitor, count);
    return count <= limit;
  };
}

export function serverCard(site: SiteSpec, publicUrl: string): object {
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    name: `${new URL(site.origin).hostname}/site`,
    title: site.title,
    version: '1.0.0',
    description: `Read only tools for ${site.title}: ${servedTools(site).map((tool) => tool.title).join(', ')}.`.slice(0, 300),
    remotes: [{ type: 'streamable-http', url: new URL('/mcp', publicUrl).href }],
  };
}

export function aiCatalog(site: SiteSpec, publicUrl: string): object {
  return {
    specVersion: '1.0',
    entries: [{
      identifier: `urn:air:${new URL(site.origin).hostname}:mcp:site`,
      type: 'application/mcp-server-card+json',
      url: new URL('/mcp/server-card', publicUrl).href,
    }],
  };
}

export function createSiteServer(site: SiteSpec, options: ServeOptions): Server {
  const origins = new Set([site.origin, ...(options.allowedOrigins ?? [])]);
  const send = gentle(options.fetch ?? fetch);
  const allowed = rateLimiter(options.requestsPerMinute ?? REQUESTS_PER_MINUTE);
  const json = (response: ServerResponse, status: number, body: object, type = 'application/json') => {
    response.writeHead(status, { 'Content-Type': type }).end(JSON.stringify(body));
  };
  const visitorOf = (request: IncomingMessage): string => {
    const header = options.addressHeader ? request.headers[options.addressHeader.toLowerCase()] : undefined;
    return (typeof header === 'string' && header) || request.socket.remoteAddress || 'unknown';
  };

  return createServer(async (request, response) => {
    const path = (request.url ?? '/').split('?')[0];
    // Discovery documents are public, and a page of any origin may read them.
    if (request.method === 'GET' && (path === '/mcp/server-card' || path === '/.well-known/ai-catalog.json')) {
      response.setHeader('Access-Control-Allow-Origin', '*');
      return path === '/mcp/server-card'
        ? json(response, 200, serverCard(site, options.publicUrl), 'application/mcp-server-card+json')
        : json(response, 200, aiCatalog(site, options.publicUrl), 'application/ai-catalog+json');
    }
    if (path !== '/mcp') return json(response, 404, { error: 'not found' });

    const { origin } = request.headers;
    response.setHeader('Vary', 'Origin');
    if (origin !== undefined) {
      if (!origins.has(origin)) return json(response, 403, { error: 'this origin may not call the server' });
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': request.headers['access-control-request-headers'] ?? 'content-type',
        'Access-Control-Max-Age': '600',
      }).end();
      return undefined;
    }
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST, OPTIONS');
      return json(response, 405, { error: 'method not allowed' });
    }
    if (!allowed(visitorKey(visitorOf(request)))) {
      response.setHeader('Retry-After', '60');
      return json(response, 429, { error: 'too many requests' });
    }
    const server = mcpServerOf(site, send);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, maxRequestBodySize: MAX_REQUEST_BYTES });
    response.on('close', () => { void transport.close(); void server.close(); });
    try {
      await server.connect(transport as Parameters<typeof server.connect>[0]);
      await transport.handleRequest(request, response);
    } catch {
      if (!response.headersSent) json(response, 500, { error: 'the server failed' });
    }
    return undefined;
  });
}
