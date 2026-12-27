// Addresses as old sites write them: in the charset of the site, with a session inside.

const SESSION = /^(?:phpsessid|jsessionid|aspsessionid\w*|oscsid|zenid|sid|cfid|cftoken)$/i;

/** The address without the session some old sites write in it, which belongs to one visitor. */
export function withoutSession(address: string): string {
  const url = new URL(address);
  url.pathname = url.pathname.replace(/;[a-z]+=[^/]*/gi, '');
  const kept = url.search.slice(1).split('&').filter((pair) => pair && !SESSION.test(pair.split('=')[0] ?? ''));
  url.search = kept.join('&');
  return url.href;
}

const tables = new Map<string, Map<string, string>>();

// What each byte above 127 means in a charset of one byte for each character. The others are written as UTF-8.
function tableOf(charset: string): Map<string, string> {
  const known = tables.get(charset);
  if (known) return known;
  const table = new Map<string, string>();
  const decoder = new TextDecoder(charset);
  if (decoder.encoding !== 'utf-8') {
    for (let byte = 128; byte < 256; byte += 1) {
      const character = decoder.decode(Uint8Array.of(byte));
      if (character.length === 1 && character !== '\uFFFD') table.set(character, `%${byte.toString(16).toUpperCase()}`);
    }
  }
  tables.set(charset, table);
  return table;
}

/** A name or value of a query as a browser would send it from a page in that charset. */
export function encodeQuery(text: string, charset: string): string {
  const table = tableOf(charset);
  return [...text.toWellFormed()].map((character) => table.get(character) ?? encodeURIComponent(character)).join('').replaceAll('%20', '+');
}

/** The names and values of a query, read as UTF-8 when they are, or else in the charset of the site. */
export function decodeQuery(search: string, charset: string): [string, string][] {
  const read = (text: string) => {
    const bytes = Buffer.from(text.replaceAll('+', ' ').replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1');
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder(charset).decode(bytes); }
  };
  return search.replace(/^\?/, '').split('&').filter(Boolean).map((pair) => {
    const at = pair.indexOf('=');
    return at < 0 ? [read(pair), ''] : [read(pair.slice(0, at)), read(pair.slice(at + 1))];
  });
}

/** The charset a type or a page declares, when this runtime can read it. */
export function charsetOf(contentType: string, start: string): string | undefined {
  const declared = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(start)?.[1];
  try { return declared && new TextDecoder(declared).encoding; } catch { return undefined; }
}
