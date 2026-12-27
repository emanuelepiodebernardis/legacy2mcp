// Records the owner's site in a browser. It follows links and sends search forms (GET) on its own, and never sends a
// form that writes. The raw HAR holds cookies, so it lives in a temporary folder and is deleted once cleaned.

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { chromium } from 'playwright';
import { encodeQuery, withoutSession } from '@legacy2mcp/runtime';
import type { Page } from 'playwright';
import { cleanHar } from './recording.ts';
import type { Recording } from './recording.ts';

export interface CaptureOptions {
  url: string;
  // The host the person confirmed they own. It has to be the host of `url`.
  confirmedHost: string;
  maxPages?: number;
  // Words to try in the site's search forms.
  searches?: string[];
  // The person drives the browser instead, and presses Enter when done.
  manual?: boolean;
}

// Following these with a GET can still end a session or delete something on an old site. Some words are looked for
// anywhere, and others only whole, since they are part of common words: the Italian for "cancelled works" is no danger.
const RISKY = /log-?out|sign-?out|log-?off|delet|destroy|remove|unsubscribe|add[-_]?to[-_]?cart|checkout|(?<!\p{L})(?:del|rm|cancel|elimina|cancella|rimuovi|esci|abmelden|l(?:oe|ö)schen|supprimer|d[eé]connexion|borrar|eliminar|cerrar[-_]?sesi[oó]n)(?!\p{L})/iu;
const DOES = /^(?:action|do|op|act|task|cmd|mode)$/i;
const CHANGES = /^(?:add|new|create|insert|edit|update|modify|save|store|post|send|submit|buy|order|vote|rate|like|approve|ban|report|subscribe|mark|empty|clear|reset|purge|drop|move|register|login)/i;
// The same page again, in another order or for the printer.
const VARIANT = /^(?:print|printable|printer|sort|sort_?by|order_?by|sort_?dir)$/i;

export function mayFollow(url: URL): boolean {
  const spaced = (text: string) => decodeURIComponentSafe(text).replace(/(\p{Ll})(\p{Lu})/gu, '$1-$2');
  if (!/\.html?$/i.test(url.pathname) && RISKY.test(spaced(url.pathname))) return false;
  return [...url.searchParams].every(([name, value]) => (
    !RISKY.test(spaced(name)) && !(DOES.test(name) && (RISKY.test(spaced(value)) || CHANGES.test(value)))
  ));
}
const decodeURIComponentSafe = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };

// Old sites put their menu in a frame, in the areas of an image or in a list that opens the page chosen.
async function linksOf(page: Page, origin: string): Promise<string[]> {
  const hrefs = await Promise.all(page.frames().map((frame) => frame.evaluate(() => [
    ...[...document.querySelectorAll('a[href], area[href]')].map((link) => (link as HTMLAnchorElement).href),
    ...[...document.querySelectorAll<HTMLOptionElement>('select[onchange] option[value]')].filter((option) => /^\S*[/.?]\S*$/.test(option.value))
      .flatMap((option) => URL.parse(option.value, document.baseURI)?.href ?? []),
  ]).catch(() => [])));
  return hrefs.flat().flatMap((href) => {
    const url = URL.parse(href);
    if (!url || url.origin !== origin || !mayFollow(url) || [...url.searchParams.keys()].some((name) => VARIANT.test(name))) return [];
    url.hash = '';
    return [withoutSession(url.href)];
  });
}

// A calendar or a long catalogue has one address for each day or book. After a few of a kind, the rest wait for the end.
const OF_A_KIND = 8;
const kindOf = (address: string) => { const url = new URL(address); return `${url.pathname.replace(/\d+/g, '#')}?${[...new Set(url.searchParams.keys())].sort()}`; };

async function crawl(page: Page, start: string, maxPages: number, searches: string[]): Promise<void> {
  const { origin } = new URL(start);
  const queue = [start];
  const later: string[] = [];
  const kinds = new Map<string, number>();
  const seen = new Set(queue);
  const forms = new Set<string>();
  const add = (urls: string[]) => urls.forEach((url) => { 
    if (seen.has(url)) return;
    seen.add(url);
    const count = (kinds.get(kindOf(url)) ?? 0) + 1;
    kinds.set(kindOf(url), count);
    (count > OF_A_KIND ? later : queue).push(url);
  });
  for (let visited = 0; visited < maxPages; visited += 1) {
    const url = queue.shift() ?? later.shift();
    if (!url) break;
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 20_000 });
      await page.waitForTimeout(150);
    } catch { continue; }
    if (new URL(page.url()).origin !== origin) continue;
    add(await linksOf(page, origin));
    // Each search form is asked once per word, as the browser would send it, with its hidden fields. A form with only
    // lists is asked for a few choices of the first.
    for (const frame of page.frames()) {
      const found = await frame.evaluate((words) => [...document.querySelectorAll('form')].filter((form) => form.method === 'get').map((form) => {
        const field = form.querySelector<HTMLInputElement>('input[type=text],input[type=search],input:not([type])') ?? form.querySelector('select');
        const values = !field?.name ? [] : field.tagName === 'SELECT' ? [...(field as unknown as HTMLSelectElement).options].map((o) => o.value).filter(Boolean).slice(0, 5) : words;
        return {
          key: `${form.action} ${field?.name}`, action: form.action, charset: document.characterSet,
          asks: values.map((value) => {
            const before = field!.value;
            field!.value = value;
            const sent = [...new FormData(form)].map(([name, content]) => [name, String(content)] as const);
            field!.value = before;
            return sent;
          }),
        };
      }), searches).catch(() => []);
      for (const { key, action, charset, asks } of found) {
        if (forms.has(key)) continue;
        forms.add(key);
        add(asks.flatMap((sent) => {
          const to = new URL(action);
          to.search = sent.map((pair) => pair.map((text) => encodeQuery(text, charset)).join('=')).join('&');
          return to.origin === origin && mayFollow(to) ? [to.href] : [];
        }));
      }
    }
  }
}

export async function capture(options: CaptureOptions): Promise<Recording> {
  const { origin, host } = new URL(options.url);
  if (options.confirmedHost !== host) {
    throw new Error(`Record only a site you own. To confirm that ${host} is yours, pass --i-own ${host}`);
  }
  const folder = await mkdtemp(join(tmpdir(), 'legacy2mcp-'));
  const har = join(folder, 'raw.har');
  // The installed Chrome, with an empty profile: the owner's own sessions stay out of the recording.
  const browser = await chromium.launch({ channel: 'chrome', headless: !options.manual });
  try {
    const context = await browser.newContext({ recordHar: { path: har, content: 'embed' } });
    const page = await context.newPage();
    if (options.manual) {
      await page.goto(options.url);
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      await terminal.question('Use the site as a visitor would, then press Enter here. ');
      terminal.close();
    } else {
      await crawl(page, options.url, options.maxPages ?? 40, options.searches ?? ['a']);
    }
    await context.close();
    return cleanHar(JSON.parse(await readFile(har, 'utf8')), origin);
  } finally {
    await browser.close();
    await rm(folder, { recursive: true, force: true });
  }
}
