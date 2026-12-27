// Turns a HAR file into the little the next steps need, with credentials and personal data gone. Cookies and headers
// are never copied, so nothing has to remember to delete them. Any HAR works: Playwright, Chrome's DevTools, or the
// captures of Reverse API Engineer.

import { charsetOf, decodeQuery, isSecretName, redactJson, redactText, withoutSession } from '@legacy2mcp/runtime';

export interface Exchange {
  method: string;
  path: string;
  query: Record<string, string>;
  // The names of the fields a request sent, never their values, except short whole numbers, which are ids.
  bodyFields: string[];
  bodyIds?: Record<string, string>;
  bodyType?: 'json' | 'form';
  status: number;
  kind: 'html' | 'json';
  body: string;
}
export interface Recording { version: 1; origin: string; charset?: string; exchanges: Exchange[] }

interface HarEntry {
  request?: { method?: string; url?: string; postData?: { mimeType?: string; text?: string; params?: { name?: string }[] } };
  response?: { status?: number; headers?: { name?: string; value?: string }[]; content?: { mimeType?: string; text?: string; encoding?: string } };
}

function cleanHtml(html: string): string {
  return redactText(html
    // Written as an entity to hide an address from robots, which would hide it from the mask as well.
    .replace(/&#(?:64|x40);|&commat;/gi, '@').replace(/&#(?:46|x2e);|&period;/gi, '.')
    .replace(/;jsessionid=[^"'?#\s>]*/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<input\b[^>]*>/gi, (tag) => {
      const name = /\bname\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1] ?? '';
      const kept = /\btype\s*=\s*["']?(?:submit|radio|checkbox)/i.test(tag) && !isSecretName(name);
      return kept ? tag : tag.replace(/\bvalue\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, 'value=""');
    }));
}

function fieldsSent(post: NonNullable<HarEntry['request']>['postData']): { type?: 'json' | 'form'; fields: [string, unknown][] } {
  if (!post?.text) return { type: 'form', fields: (post?.params ?? []).flatMap((param) => (param.name ? [[param.name, '']] : [])) };
  try {
    const data: unknown = JSON.parse(post.text);
    if (data && typeof data === 'object' && !Array.isArray(data)) return { type: 'json', fields: Object.entries(data) };
  } catch { /* Not JSON. */ }
  return /urlencoded/i.test(post.mimeType ?? '') ? { type: 'form', fields: [...new URLSearchParams(post.text)] } : { fields: [] };
}

function decodePath(pathname: string): string {
  try {
    return decodeURI(pathname);
  } catch {
    // Not UTF-8, as /sanit%E0.htm: it stays as the site wrote it.
    return pathname;
  }
}

/** The path as a person reads it, or null when it holds personal data or cannot be a tool's address. */
function readablePath(pathname: string): string | null {
  const path = decodePath(pathname);
  return redactText(path) === path && !/[{}\\?#]/.test(path) && !path.startsWith('//') ? path : null;
}

export function cleanHar(har: unknown, origin: string): Recording {
  const entries = (har as { log?: { entries?: HarEntry[] } } | null)?.log?.entries;
  if (!Array.isArray(entries)) throw new Error('This is not a HAR file: it holds no log.entries');
  const exchanges: Exchange[] = [];
  const textOf = (content: NonNullable<HarEntry['response']>['content']) => (
    content?.encoding === 'base64' ? Buffer.from(content.text ?? '', 'base64').toString('utf8') : content?.text ?? ''
  );
  const charset = entries.filter(({ request, response }) => URL.parse(request?.url ?? '')?.origin === origin && /html/i.test(response?.content?.mimeType ?? ''))
    .map(({ response }) => charsetOf([response?.content?.mimeType, response?.headers?.find((header) => /^content-type$/i.test(header.name ?? ''))?.value].join(' '), textOf(response?.content).slice(0, 2048)))
    .find(Boolean) ?? 'utf-8';
  for (const { request, response } of entries) {
    const asked = URL.parse(request?.url ?? '');
    const url = asked && new URL(withoutSession(asked.href));
    const mime = response?.content?.mimeType ?? '';
    const kind = /json/i.test(mime) ? 'json' : /html/i.test(mime) ? 'html' : null;
    const path = url && readablePath(url.pathname);
    if (!url || !path || url.origin !== origin || !kind) continue;
    const text = textOf(response?.content);
    let body = '';
    if (kind === 'html') {
      body = cleanHtml(text);
    } else {
      try { body = JSON.stringify(redactJson(JSON.parse(text))); } catch { continue; }
    }
    const sent = fieldsSent(request?.postData);
    const fields = sent.fields.filter(([name]) => !isSecretName(name));
    const ids = fields.flatMap(([name, value]) => (/^\d{1,6}$/.test(String(value)) ? [[name, String(value)]] : []));
    exchanges.push({
      method: (request?.method ?? 'GET').toUpperCase(),
      path,
      query: Object.fromEntries(decodeQuery(url.search, charset).filter(([name]) => !isSecretName(name)).map(([k, v]) => [k, redactText(v)])),
      bodyFields: fields.map(([name]) => name),
      ...(ids.length ? { bodyIds: Object.fromEntries(ids) } : {}),
      ...(fields.length && sent.type ? { bodyType: sent.type } : {}),
      status: response?.status ?? 0,
      kind,
      body,
    });
  }
  return { version: 1, origin, charset, exchanges };
}
