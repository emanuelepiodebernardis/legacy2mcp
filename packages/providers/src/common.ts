import type { ChatMessage, ChatRequest, ChatResponse, ToolCall, ToolDefinition } from '@tensorpass/aiconnect';
import type { SseEvent } from './sse.ts';

export class ProviderError extends Error {
  provider: string;
  status: number;
  retryAfter?: number;

  constructor(provider: string, status: number, message: string, retryAfter?: number) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

// What an adapter gives `createSession`: the HTTP call of a request and the reader of its stream.
export interface Adapter {
  url: string;
  headers: Record<string, string>;
  body(request: ChatRequest): unknown;
  read(events: AsyncIterable<SseEvent>, request: ChatRequest): Promise<ChatResponse>;
}

// A failure the provider reports inside the stream, or a stream that cannot be used.
export class StreamError extends Error {
  status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

export const NO_END = 'the stream ended without its end marker';

export function parseData(data: string): any {
  try {
    return JSON.parse(data);
  } catch {
    throw new StreamError('the stream sent an event that is not JSON');
  }
}

export function toolArguments(name: string, value: unknown): Record<string, unknown> {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value.trim() || '{}');
    } catch {
      parsed = undefined;
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new StreamError(`the arguments of the call to "${name}" are not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

export function textOnly(content: Extract<ChatMessage, { role: 'user' | 'tool' }>['content']): string {
  if (typeof content === 'string') return content;
  return content.map((part) => {
    if (part.type !== 'text') throw new Error(`${part.type} parts are not supported`);
    return part.text;
  }).join('\n');
}

export function systemText(messages: ChatMessage[]): string {
  return messages.flatMap((message) => (message.role === 'system' ? [message.content] : [])).join('\n\n');
}

// MCP lets a tool name hold dots and run to 128 characters, which some APIs refuse:
// https://modelcontextprotocol.io/specification/2025-11-25/server/tools#tool-names
export interface NameRule {
  refused: RegExp;
  length: number;
}
// OpenAI takes 64 characters of this set; Anthropic takes 128, so the stricter length serves both.
// https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
export const OPENAI_NAMES: NameRule = { refused: /[^a-zA-Z0-9_-]/g, length: 64 };
// https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools
export const ANTHROPIC_NAMES: NameRule = { refused: /[^a-zA-Z0-9_-]/g, length: 128 };
// https://aistudio.google.com/api-reference/generate-content
export const GEMINI_NAMES: NameRule = { refused: /[^a-zA-Z0-9_.:-]/g, length: 128 };

// The name an API is given: the tool's own when it takes it. A changed one ends in a hash of the original, so two
// tools never share it and a replayed call gets the same one in a new session.
export function wireName(name: string, { refused, length }: NameRule): string {
  const clean = name.replace(refused, '_');
  if (clean === name && name.length <= length) return name;
  let hash = 0x811c9dc5;
  for (const character of name) hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01000193) >>> 0;
  return `${clean.slice(0, length - 9)}_${hash.toString(16).padStart(8, '0')}`;
}

// The tool's own name for a name the model called.
export function ownName(name: string, tools: ToolDefinition[] | undefined, rule: NameRule): string {
  return tools?.find((tool) => wireName(tool.name, rule) === name)?.name ?? name;
}

// Whether a result is the one AI Connect writes for a failed call, bare or inside its guard's envelope.
export function isFailure(result: string): boolean {
  return /^(<tool-result-[0-9a-f]+>\n)?Tool error: /.test(result);
}

// The status of a failure named inside a stream, which has no HTTP status of its own.
export function streamStatus(code: unknown): number {
  if (typeof code === 'number') return code;
  const name = String(code);
  return name.includes('rate_limit') ? 429 : name.includes('overloaded') ? 529 : 502;
}

// An answer the token limit or a filter stopped runs none of its calls, whose arguments may be unfinished.
export const isCut = (reason: string) => reason === 'length' || reason === 'contentFilter';

// Under which an adapter keeps what the provider sent for an answer and wants back unchanged. Two answers can have the
// same words, so what the visitor had said until then tells them apart.
export function turnKey(before: ChatMessage[], content: string, toolCalls?: ToolCall[]): string {
  if (toolCalls?.[0]) return `call:${toolCalls[0].id}`;
  return `text:${JSON.stringify([before.flatMap((message) => (message.role === 'user' ? [message.content] : [])), content])}`;
}
