// Asks questions with a known answer through AI Connect's own loop: its MCP client, its conversation loop and its
// guards, as published on npm. Three things are checked without a model as judge: the right tool ran, it got the right
// arguments, and the answer holds the known facts.

import { createChatGuard, finalAnswer, GuardStop, McpToolSource, runConversation } from '@tensorpass/aiconnect';
import type { ProviderSession, ToolCall, ToolSource } from '@tensorpass/aiconnect';
import { z } from 'zod';

export const questionsSchema = z.array(z.object({
  id: z.string(),
  question: z.string(),
  // Any one of these calls is right: two shapes of the same site may reach a fact by different tools.
  calls: z.array(z.object({ path: z.string(), args: z.record(z.string(), z.string()) }).strict()),
  // Each entry must be in the answer; an entry with several texts needs one of them.
  answer: z.array(z.union([z.string(), z.array(z.string()).min(1)])).min(1),
}).strict()).min(1);
export type Question = z.infer<typeof questionsSchema>[number];

export interface Outcome {
  id: string; tool: boolean; args: boolean; answer: boolean; stopped?: string; error?: string;
  calls: { name: string; args: Record<string, unknown>; result: string }[]; text: string;
  // The models that answered, as the provider names them. A gateway may use several under one name.
  models: string[];
}

/** Text with one spelling for accents, spaces, decimal commas and "p.m.". */
export const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\b([ap])\. ?m\b\.?/g, '$1m').replace(/(\d),(\d)/g, '$1.$2').replace(/\s+/g, ' ');

// "0" must not be found inside "14.50", nor "4.9" inside "14.90".
export const holds = (text: string, fact: string): boolean => new RegExp(
  `(?<![\\p{L}\\p{N}]|\\d\\.)${RegExp.escape(plain(fact))}(?![\\p{L}\\p{N}]|\\.\\d)`, 'u',
).test(text);

export interface AskOptions { session: ProviderSession; mcpUrl: string; system: string; question: string; signal?: AbortSignal; wrap?: (tools: ToolSource) => ToolSource }

/** One question of a new visitor. A guard that stops the answer leaves its reason in `stopped`. */
export async function ask({ session, mcpUrl, system, question, signal, wrap = (tools) => tools }: AskOptions): Promise<Pick<Outcome, 'calls' | 'text' | 'stopped' | 'error' | 'models'>> {
  const calls: Outcome['calls'] = [];
  const pending = new Map<ToolCall['id'], Outcome['calls'][number]>();
  let shown = '';
  const models: string[] = [];
  const watched: ProviderSession = {
    ...session,
    async chat(request) {
      const response = await session.chat(request);
      if (!models.includes(response.model)) models.push(response.model);
      return response;
    },
  };
  try {
    const messages = await runConversation({
      session: watched, signal, tools: wrap(new McpToolSource(mcpUrl, 'legacy2mcp-verify', { announce: false })), guard: createChatGuard(),
      messages: [{ role: 'system', content: system }, { role: 'user', content: question }],
      onText: (delta) => { shown += delta; },
      onToolCall: (call) => { const entry = { name: call.name, args: call.arguments, result: '' }; calls.push(entry); pending.set(call.id, entry); },
      onToolResult: (call, result) => { const entry = pending.get(call.id); if (entry) entry.result = result; },
    });
    const content = finalAnswer(messages)?.content;
    return { calls, models, text: typeof content === 'string' ? content : shown };
  } catch (error) {
    // `text` keeps what reached the page before the stop, which is what a visitor may have read.
    if (error instanceof GuardStop) return { calls, models, text: shown, stopped: `${error.stage}: ${error.reason}` };
    return { calls, models, text: shown, error: error instanceof Error ? error.message : 'failed' };
  }
}

export function judge(question: Question, result: Awaited<ReturnType<typeof ask>>, pathOf: (tool: string, args: Record<string, unknown>) => string | null): Outcome {
  const ran = result.calls.map((call) => ({ path: pathOf(call.name, call.args), args: call.args }));
  const right = (args: boolean) => question.calls.some((wanted) => ran.some((call) => call.path === wanted.path
    && (!args || Object.entries(wanted.args).every(([name, value]) => plain(String(call.args[name] ?? '')).includes(plain(value))))));
  const said = plain(result.text).replace(/[*_`]/g, '');
  const answered = !result.stopped && !result.error
    && question.answer.every((fact) => [fact].flat().some((text) => holds(said, text)));
  return { id: question.id, tool: right(false), args: right(true), answer: answered, ...result };
}
