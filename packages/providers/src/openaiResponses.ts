// OpenAI Responses API, streaming, stateless (`store: false`).
// https://developers.openai.com/api/reference/resources/responses/methods/create
// https://developers.openai.com/api/reference/resources/responses/streaming-events
// https://developers.openai.com/api/docs/guides/function-calling
// Reasoning items go back with the tool results, and assistant messages keep their `phase`:
// https://developers.openai.com/api/docs/guides/reasoning
import type { ChatMessage, FinishReason, ToolCall } from '@tensorpass/aiconnect';
import {
  NO_END, OPENAI_NAMES, StreamError, isCut, ownName, parseData, streamStatus, systemText, textOnly, toolArguments,
  turnKey, wireName,
} from './common.ts';
import type { Adapter } from './common.ts';
import { parameters } from './openai.ts';

const INCOMPLETE: Record<string, FinishReason> = { max_output_tokens: 'length', content_filter: 'contentFilter' };

export function openaiResponses(model: string, key: string, baseUrl = 'https://api.openai.com/v1'): Adapter {
  // The output items of each answer that called tools, as they came.
  const answers = new Map<string, unknown[]>();

  function toItems(message: ChatMessage): unknown[] {
    if (message.role === 'system') return [];
    if (message.role === 'tool') {
      return [{ type: 'function_call_output', call_id: message.toolCallId, output: textOnly(message.content) }];
    }
    if (message.role === 'user') return [{ role: 'user', content: textOnly(message.content) }];
    return answers.get(turnKey([], message.content, message.toolCalls)) ?? [
      ...(message.content ? [{ role: 'assistant', content: message.content }] : []),
      ...(message.toolCalls ?? []).map((call) => (
        {
          type: 'function_call', call_id: call.id, name: wireName(call.name, OPENAI_NAMES),
          arguments: JSON.stringify(call.arguments),
        }
      )),
    ];
  }

  return {
    url: `${baseUrl.replace(/\/+$/, '')}/responses`,
    headers: { authorization: `Bearer ${key}` },

    body({ messages, tools, options = {} }) {
      const { toolChoice: choice, responseFormat: format } = options;
      if (options.stop?.length) throw new Error('the Responses API has no stop sequences');
      return {
        model,
        stream: true,
        store: false,
        // The default for stateless requests, asked for in case a compatible server needs it.
        include: ['reasoning.encrypted_content'],
        instructions: systemText(messages) || undefined,
        input: messages.flatMap(toItems),
        // Left out, `strict` rewrites the schema and makes optional arguments required.
        tools: tools?.length ? tools.map((tool) => ({
          type: 'function', name: wireName(tool.name, OPENAI_NAMES), description: tool.description,
          parameters: parameters(tool.inputSchema), strict: false,
        })) : undefined,
        tool_choice: !tools?.length ? undefined
          : typeof choice === 'object' ? { type: 'function', name: wireName(choice.name, OPENAI_NAMES) } : choice,
        parallel_tool_calls: tools?.length ? options.parallelToolCalls : undefined,
        max_output_tokens: options.maxTokens,
        temperature: options.temperature,
        top_p: options.topP,
        text: !format ? undefined : {
          format: !format.schema ? { type: 'json_object' } : {
            type: 'json_schema', name: format.name ?? 'response', schema: format.schema, strict: format.strict,
          },
        },
      };
    },

    async read(events, request) {
      const items: any[] = [];
      let content = '';
      let refused = false;
      let response: any;

      for await (const { data } of events) {
        const event = parseData(data);
        if (event.type === 'error' || event.type === 'response.failed') {
          const { code, message } = event.response?.error ?? event.error ?? event;
          throw new StreamError(`${code}: ${message ?? 'the answer stopped'}`, streamStatus(code));
        }
        if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') {
          refused ||= event.type === 'response.refusal.delta';
          content += event.delta;
          request.onText?.(event.delta);
        } else if (event.type === 'response.output_item.done') {
          // Only the finished item holds the whole arguments and encrypted reasoning.
          items[event.output_index] = event.item;
        } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
          response = event.response;
          break;
        }
      }

      if (!response) throw new StreamError(NO_END);
      const why = response.incomplete_details?.reason;
      const cut = response.status === 'incomplete' ? INCOMPLETE[why] : undefined;
      if (response.status === 'incomplete' && !cut) {
        throw new StreamError(`the answer ended with the reason "${why}"`);
      }
      const reason = refused ? 'contentFilter' : cut ?? 'stop';
      // AI Connect's loop runs no call of a cut answer, and unfinished arguments cannot be read.
      const toolCalls: ToolCall[] = isCut(reason) ? [] : items
        .filter((item) => item?.type === 'function_call')
        .map((item) => ({
          id: item.call_id, name: ownName(item.name, request.tools, OPENAI_NAMES),
          arguments: toolArguments(item.name, item.arguments),
        }));
      // A cut answer is not kept: the API refuses a reasoning item without the item that followed it.
      if (toolCalls.length && !cut) answers.set(turnKey([], content, toolCalls), items.filter(Boolean));

      const { usage } = response;
      return {
        message: { role: 'assistant', content, ...(toolCalls.length ? { toolCalls } : {}) },
        finishReason: reason === 'stop' && toolCalls.length ? 'toolCalls' : reason,
        model: response.model ?? model,
        usage: usage && {
          inputTokens: usage.input_tokens ?? 0,
          outputTokens: usage.output_tokens ?? 0,
          cachedInputTokens: usage.input_tokens_details?.cached_tokens ?? 0,
        },
      };
    },
  };
}
