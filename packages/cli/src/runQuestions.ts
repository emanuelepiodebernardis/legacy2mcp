// Serves the site file on a local port and asks the model every question, one new visitor each, a few at a time.

import type { AddressInfo } from 'node:net';
import { createSiteServer, requestUrl } from '@legacy2mcp/runtime';
import type { Arguments, SiteSpec } from '@legacy2mcp/runtime';
import { sessionFor } from './session.ts';
import { ask, judge } from './verify.ts';
import type { Outcome, Question } from './verify.ts';

const AT_ONCE = 3;

export async function runQuestions(site: SiteSpec, questions: Question[], target: string, session = sessionFor(target)): Promise<Outcome[]> {
  const server = createSiteServer(site, { publicUrl: 'http://127.0.0.1', requestsPerMinute: Infinity });
  await new Promise<void>((ready) => { server.listen(0, '127.0.0.1', ready); });
  const mcpUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const system = `You answer visitors of ${site.title}. Use the tools for facts about the site. If they do not hold the answer, say so. Today is ${new Date().toISOString().slice(0, 10)}.`;
  const pathOf = (name: string, args: Record<string, unknown>) => {
    const tool = site.tools.find((candidate) => candidate.name === name);
    try { return tool ? decodeURI(new URL(requestUrl(site, tool, args as Arguments)).pathname) : null; } catch { return null; }
  };
  try {
    const outcomes: Outcome[] = [];
    const waiting = [...questions.entries()];
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const [index, question] = next;
        const result = await ask({ session, mcpUrl, system, question: question.question, signal: AbortSignal.timeout(120_000) });
        outcomes[index] = judge(question, result, pathOf);
      }
    }));
    return outcomes;
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
