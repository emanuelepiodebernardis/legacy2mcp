// Notices that the site changed under the tools. For each tool it keeps the shape of the answer, never its content:
// the keys of JSON, and the labels, form fields and classes of a page. A shape that lost something is a tool that may
// now answer wrongly while still answering. A site that says "not found" with status 200 has another title, so it shows.

import { bodyOf, callSite, elementsOf, attr, fetchOnSite, requestUrl, servedTools, SiteError } from '@legacy2mcp/runtime';
import type { Arguments, SiteFetch, SiteSpec, ToolSpec } from '@legacy2mcp/runtime';
import { parse } from 'parse5';
import { labelsOf, textOf } from './analyze.ts';

export type Contract = Record<string, string[]>;
export interface Drift { call: string; problem: 'broken' | 'changed'; detail: string }

function jsonShape(value: unknown, path = '$'): string[] {
  if (Array.isArray(value)) return [...new Set([`${path}: array`, ...value.flatMap((item) => jsonShape(item, `${path}[]`))])];
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => jsonShape(item, `${path}.${key}`));
  return [`${path}: ${value === null ? 'null' : typeof value}`];
}

function pageShape(html: string): string[] {
  const document = parse(html);
  const shape = new Set(labelsOf(document).map((label) => `label ${label}`));
  for (const tag of ['title', 'h1']) {
    const first = [...elementsOf(document)].find((element) => element.tagName === tag);
    if (first && textOf(first)) shape.add(`${tag} ${textOf(first)}`);
  }
  for (const element of elementsOf(document)) {
    const name = attr(element, 'name');
    if (name && ['input', 'select', 'textarea'].includes(element.tagName)) shape.add(`field ${name}`);
    for (const style of (attr(element, 'class') ?? '').split(/\s+/).filter(Boolean)) shape.add(`class ${style}`);
  }
  return [...shape];
}

// The recorded example, and every value of a closed list in the path, since each one is a page that can move.
function callsOf(tool: ToolSpec): Arguments[] {
  const listed = tool.params.find((param) => param.in === 'path' && param.enum);
  return listed ? (listed.enum ?? []).map((value) => ({ ...tool.example, [listed.name]: value })) : [tool.example];
}

export async function readContract(site: SiteSpec, send?: SiteFetch): Promise<{ contract: Contract; failed: Drift[] }> {
  const contract: Contract = {};
  const failed: Drift[] = [];
  for (const tool of servedTools(site)) {
    for (const args of callsOf(tool)) {
      const call = `${tool.name} ${JSON.stringify(args)}`;
      try {
        await callSite(site, tool, args, send);
        const { body } = await fetchOnSite(site, requestUrl(site, tool, args), send, bodyOf(site, tool, args));
        contract[call] = (tool.response === 'json' ? jsonShape(JSON.parse(body)) : pageShape(body)).sort();
      } catch (error) {
        failed.push({ call, problem: 'broken', detail: error instanceof SiteError ? error.message : 'the answer cannot be read' });
      }
    }
  }
  return { contract, failed };
}

export function compare(before: Contract, now: { contract: Contract; failed: Drift[] }): Drift[] {
  const drift = [...now.failed];
  for (const [call, shape] of Object.entries(before)) {
    const current = now.contract[call];
    if (!current) {
      if (!now.failed.some((failure) => failure.call === call)) drift.push({ call, problem: 'changed', detail: 'the tool or its example is gone from the site file' });
      continue;
    }
    const lost = shape.filter((part) => !current.includes(part));
    if (lost.length) drift.push({ call, problem: 'changed', detail: `lost ${lost.join(', ')}` });
  }
  return drift;
}
