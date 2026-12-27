// OpenAI Chat Completions, streaming. OpenRouter speaks the same format.
// https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
// https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events
// OpenAI's reasoning guide says some reasoning models take no function calls on this endpoint:
// https://developers.openai.com/api/docs/guides/reasoning
import type { ChatMessage, FinishReason, ToolCall, Usage } from '@tensorpass/aiconnect';
import {
  NO_END, OPENAI_NAMES, StreamError, isCut, ownName, parseData, streamStatus, textOnly, toolArguments, wireName,
} from './common.ts';
import type { Adapter } from './common.ts';

const FINISH: Record<string, FinishReason> = {
  stop: 'stop', length: 'length', tool_calls: 'toolCalls', content_filter: 'contentFilter',
};

// OpenAI has refused the schema of a tool without arguments when it names no properties:
// https://github.com/github/github-mcp-server/pull/1553
export const parameters = (schema: Record<string, unknown>) => (
  schema.type === 'object' && !schema.properties ? { ...schema, properties: {} } : schema
);

// The key of an answer's reasoning: its first call, whole, since some providers repeat ids.
const firstCall = ([call]: ToolCall[]) => JSON.stringify([call!.id, call!.name, call!.arguments]);

// Joins the streamed pieces of OpenRouter's `reasoning_details`, which must go back as the model wrote them:
// https://openrouter.ai/docs/guides/best-practices/reasoning-tokens
function addReasoning(blocks: any[], pieces: any[]) {
  for (const piece of pieces) {
    const field = { 'reasoning.text': 'text', 'reasoning.summary': 'summary' }[piece.type as string];
    const last = blocks.at(-1);
    if (!field || last?.type !== piece.type || last.signature) {
      blocks.push({ ...piece });
      continue;
    }
    last[field] = `${last[field] ?? ''}${piece[field] ?? ''}`;
    if (piece.signature) last.signature = piece.signature;
    last.format ||= piece.format;
  }
}

function toMessage(message: ChatMessage, reasoning: Map<string, unknown[]>): unknown {
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.toolCallId, content: textOnly(message.content) };
  }
  if (message.role === 'user') return { role: 'user', content: textOnly(message.content) };
  if (message.role === 'system') return message;
  return {
    role: 'assistant',
    content: message.content,
    reasoning_details: message.toolCalls?.length ? reasoning.get(firstCall(message.toolCalls)) : undefined,
    tool_calls: message.toolCalls?.length ? message.toolCalls.map((call) => ({
      id: call.id, type: 'function', function: { name: wireName(call.name, OPENAI_NAMES), arguments: JSON.stringify(call.arguments) },
    })) : undefined,
  };
}

export function openai(model: string, key: string, baseUrl = 'https://api.openai.com/v1'): Adapter {
  const reasoning = new Map<string, unknown[]>();

  return {
    url: `${baseUrl.replace(/\/+$/, '')}/chat/completions`,
    headers: { authorization: `Bearer ${key}` },

    body({ messages, tools, options = {} }) {
      const { toolChoice: choice, responseFormat: format } = options;
      return {
        model,
        stream: true,
        stream_options: { include_usage: true },
        messages: messages.map((message) => toMessage(message, reasoning)),
        tools: tools?.length ? tools.map((tool) => ({
          type: 'function',
          function: {
            name: wireName(tool.name, OPENAI_NAMES), description: tool.description,
            parameters: parameters(tool.inputSchema),
          },
        })) : undefined,
        tool_choice: !tools?.length ? undefined
          : typeof choice === 'object'
            ? { type: 'function', function: { name: wireName(choice.name, OPENAI_NAMES) } } : choice,
        parallel_tool_calls: tools?.length ? options.parallelToolCalls : undefined,
        max_completion_tokens: options.maxTokens,
        temperature: options.temperature,
        top_p: options.topP,
        stop: options.stop,
        response_format: !format ? undefined : !format.schema ? { type: 'json_object' } : {
          type: 'json_schema',
          json_schema: { name: format.name ?? 'response', schema: format.schema, strict: format.strict },
        },
      };
    },

    async read(events, request) {
      const calls = new Map<number | string, { id: string; name: string; arguments: string }>();
      const details: unknown[] = [];
      let slot: number | string = 0;
      let content = '';
      let answeredBy = model;
      let finish: string | undefined;
      let refused = false;
      let ended = false;
      let usage: Usage | undefined;

      for await (const { data } of events) {
        if (data === '[DONE]') {
          ended = true;
          break;
        }
        const chunk = parseData(data);
        if (chunk.error) {
          const { message, code, type, metadata } = chunk.error;
          const raw = typeof metadata?.raw === 'string' ? `: ${metadata.raw}` : '';
          throw new StreamError(`${message ?? 'the answer stopped'}${raw}`, streamStatus(code ?? type));
        }
        answeredBy = chunk.model ?? answeredBy;
        if (chunk.usage) {
          usage = {
            inputTokens: chunk.usage.prompt_tokens ?? 0,
            outputTokens: chunk.usage.completion_tokens ?? 0,
            cachedInputTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
          };
        }
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        refused ||= Boolean(choice.delta?.refusal);
        const text: string = choice.delta?.content || choice.delta?.refusal || '';
        if (text) {
          content += text;
          request.onText?.(text);
        }
        addReasoning(details, choice.delta?.reasoning_details ?? []);
        for (const delta of choice.delta?.tool_calls ?? []) {
          // Some compatible servers send no index: a new id then starts a call, and no id continues the last one.
          slot = delta.index ?? (delta.id || slot);
          const call = calls.get(slot) ?? { id: '', name: '', arguments: '' };
          calls.set(slot, call);
          call.id ||= delta.id ?? '';
          call.name ||= delta.function?.name ?? '';
          call.arguments += delta.function?.arguments ?? '';
        }
        finish = choice.finish_reason ?? finish;
      }

      if (!ended || !finish) throw new StreamError(NO_END);
      const reason = refused ? 'contentFilter' : FINISH[finish];
      if (!reason) throw new StreamError(`the answer ended with the reason "${finish}"`);
      // AI Connect's loop runs no call of a cut answer, and unfinished arguments cannot be read.
      const toolCalls = isCut(reason) ? [] : [...calls]
        .sort(([a], [b]) => Number(a) - Number(b) || 0).map(([, call]) => ({
          id: call.id || `call_${crypto.randomUUID()}`,
          name: ownName(call.name, request.tools, OPENAI_NAMES),
          arguments: toolArguments(call.name, call.arguments),
        }));
      if (toolCalls.length && details.length) reasoning.set(firstCall(toolCalls), details);
      return {
        message: { role: 'assistant', content, ...(toolCalls.length ? { toolCalls } : {}) },
        finishReason: reason === 'stop' && toolCalls.length ? 'toolCalls' : reason,
        model: answeredBy,
        usage,
      };
    },
  };
}
