// Reads an old HTML page as a visitor sees it: the main text, tables and definition lists row by row, and the links
// that stay on the site. Links that leave the site are dropped. AI Connect's answer guard trusts an address that a
// tool returns in a field of its own, so passing on a link from a review would hand an attacker a trusted address.
// What strangers wrote, such as reviews, comes back apart from what the site says, and its links are dropped too.

import { parse } from 'parse5';
import { withoutSession } from './address.ts';
import type { DefaultTreeAdapterMap } from 'parse5';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

const SKIPPED = new Set(['script', 'style', 'noscript', 'template', 'head', 'nav', 'svg', 'iframe', 'object', 'button', 'select', 'textarea']);
const BLOCKS = new Set(['p', 'div', 'li', 'tr', 'table', 'dl', 'dt', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br', 'section', 'article', 'blockquote', 'pre', 'ul', 'ol', 'hr', 'main', 'fieldset']);
const STRANGERS = new Set(['review', 'reviews', 'comment', 'comments', 'commentlist', 'guestbook', 'testimonial', 'testimonials', 'feedback', 'reply', 'replies']);
const STRANGERS_TYPE = /schema\.org\/(?:\w*Review|Comment|UserComments)\b/i;
const CHROME = /^(?:menu|nav|navigation|footer|header|sidebar|breadcrumbs?|cookie-?(?:banner|notice))$/i;

export const isElement = (node: Node): node is Element => 'tagName' in node;
export const attr = (element: Element, name: string): string | undefined => element.attrs.find((a) => a.name === name)?.value;
export const childrenOf = (node: Node): Node[] => ('childNodes' in node ? node.childNodes : []);

export function* elementsOf(node: Node): Generator<Element> {
  for (const child of childrenOf(node)) {
    if (isElement(child)) yield child;
    yield* elementsOf(child);
  }
}

function hidden(element: Element): boolean {
  const style = attr(element, 'style') ?? '';
  return attr(element, 'hidden') !== undefined
    || /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])|font-size\s*:\s*0(?![.\d])/i.test(style);
}

// A search box is no text of the page, but ASP.NET and other old tools put the whole page inside one form.
function onlyFields(form: Element): boolean {
  return ![...elementsOf(form)].some((element) => /^(?:h[1-4]|p)$/.test(element.tagName)
    || (element.tagName === 'a' && attr(element, 'href')) || attr(element, 'name') === '__VIEWSTATE');
}

/** The address a link of the page is relative to. */
export function baseOf(document: Node, pageUrl: string): string {
  const base = [...elementsOf(document)].find((element) => element.tagName === 'base' && attr(element, 'href'));
  return URL.parse((base && attr(base, 'href')) ?? '', pageUrl)?.href ?? pageUrl;
}

const skipped = (element: Element): boolean => (
  (element.tagName === 'form' && onlyFields(element)) ||
  SKIPPED.has(element.tagName) || hidden(element) || [attr(element, 'id'), attr(element, 'role')].some((v) => v && CHROME.test(v))
);

/**
 * Whether a class, an id or a key of JSON names what visitors write: "product_reviews", "commentBody". A name that says
 * how many there are, or whether there are any, such as "reviewCount" or "has-comments", does not.
 */
export function namesStrangers(name: string): boolean {
  const words = name.replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  return words.some((word) => STRANGERS.has(word)) && !words.some((word) => /^(?:has|no|with|without|count|counts|number|total|num|allow|enabled?|status|average|avg|score|url|link)$/.test(word));
}

export interface PageContent { title: string; text: string; fromStrangers: string; links: { text: string; url: string }[] }

export function readPage(html: string, pageUrl: string, visitorContent: string[] = [], menu: string[] = []): PageContent {
  const document = parse(html);
  const { origin } = new URL(pageUrl);
  const base = baseOf(document, pageUrl);
  const inMenu = new Set(menu);
  const links = new Map<string, string>();
  const strangers: string[] = [];
  let insideStrangers = false;
  const byStrangers = (element: Element) => STRANGERS_TYPE.test(attr(element, 'itemtype') ?? '')
    || ['id', 'class', 'itemprop'].flatMap((name) => (attr(element, name) ?? '').split(/\s+/))
      .some((name) => name && (namesStrangers(name) || visitorContent.includes(name)));
  const inline = (text: string) => text.replace(/\s+/g, ' ');

  const tidy = (raw: string) => raw.split('\n').map((line) => line.trim().replace(/ \|$/, '')).filter(Boolean).join('\n');
  const textOf = (node: Node): string => {
    if (node.nodeName === '#text') return inline((node as DefaultTreeAdapterMap['textNode']).value);
    if (!isElement(node)) return childrenOf(node).map(textOf).join('');
    if (skipped(node)) return '';
    if (!insideStrangers && !['html', 'body'].includes(node.tagName) && byStrangers(node)) {
      insideStrangers = true;
      strangers.push(tidy(textOf(node)));
      insideStrangers = false;
      return '\n';
    }
    const text = childrenOf(node).map(textOf).join('');
    const target = attr(node, 'href');
    if (node.tagName === 'a' && target !== undefined) {
      const href = URL.parse(target, base);
      if (href?.origin === origin && !href.username && text.trim() && !insideStrangers) {
        const address = withoutSession(href.href);
        if (inMenu.has(address.slice(origin.length))) return ' ';
        links.set(address, inline(text).trim());
      }
    }
    if (node.tagName === 'td' || node.tagName === 'th') return `${text.trim()} | `;
    if (node.tagName === 'dd') return `: ${text.trim()}\n`;
    return BLOCKS.has(node.tagName) ? `\n${text}${node.tagName === 'dt' ? '' : '\n'}` : text;
  };

  const text = tidy(textOf(document));
  const title = [...elementsOf(document)].find((element) => element.tagName === 'title');
  return {
    title: title ? inline(childrenOf(title).map((n) => ('value' in n ? n.value : '')).join('')).trim() : '',
    text,
    fromStrangers: strangers.filter(Boolean).join('\n'),
    links: [...links].map(([url, label]) => ({ text: label, url })),
  };
}
