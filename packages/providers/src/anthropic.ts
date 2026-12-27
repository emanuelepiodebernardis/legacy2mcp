// Anthropic Messages API, streaming, API version 2026-10-21 (which refuses temperature and top_p).
// https://platform.claude.com/docs/en/build-with-claude/streaming
// https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls
// Thinking blocks go back unchanged, and `system` and `tools` stay the same across a tool loop:
// https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
import type { ChatMessage, FinishReason, ToolCall, ToolDefinition } from '@tensorpass/aiconnect';
import {
  ANTHROPIC_NAMES, NO_END, StreamError, isCut, isFailure, ownName, parseData, streamStatus, systemText, textOnly,
  toolArguments, turnKey, wireName,
} from './common.ts';
import type { Adapter } from './common.ts';

// max_tokens is required by the API.
const DEFAULT_MAX_TOKENS = 8192;

const FINISH: Record<string, FinishReason> = {
  end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', model_context_window_exceeded: 'length',
  tool_use: 'toolCalls', refusal: 'contentFilter',
};

export function anthropic(model: string, key: string, baseUrl = 'https://api.anthropic.com/v1'): Adapter {
  // The content blocks of each answer as they came, thinking included.
  const answers = new Map<string, any[]>();
  // Each tool result as first sent: the loop adds a note to the last one only for one request.
  const results = new Map<string, string>();
  let lastTools: ToolDefinition[] | undefined;

  function toMessages(messages: ChatMessage[]): unknown[] {
    const sent: { role: string; content: unknown }[] = [];
    let block: unknown[] | undefined;
    for (const [index, message] of messages.entries()) {
      if (message.role === 'system') continue;
      if (message.role === 'tool') {
        const content = results.get(message.toolCallId) ?? textOnly(message.content);
        results.set(message.toolCallId, content);
        // All the results of one answer go in one user message.
        if (!block) sent.push({ role: 'user', content: block = [] });
        block.push({
          type: 'tool_result', tool_use_id: message.toolCallId, content,
          ...(isFailure(content) ? { is_error: true } : {}),
        });
        continue;
      }
      block = undefined;
      if (message.role === 'user') {
        sent.push({ role: 'user', content: textOnly(message.content) });
        continue;
      }
      const content = answers.get(turnKey(messages.slice(0, index), message.content, message.toolCalls)) ?? [
        ...(message.content.trim() ? [{ type: 'text', text: message.content }] : []),
        ...(message.toolCalls ?? []).map((call) => (
          { type: 'tool_use', id: call.id, name: wireName(call.name, ANTHROPIC_NAMES), input: call.arguments }
        )),
      ];
      if (content.length) sent.push({ role: 'assistant', content });
    }
    return sent;
  }

  return {
    url: `${baseUrl.replace(/\/+$/, '')}/messages`,
    headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21' },

    body({ messages, tools, options = {} }) {
      const { toolChoice: choice, responseFormat: format } = options;
      // The loop's last step offers no tools. Removing them would change the prefix of earlier thinking.
      const closing = !tools?.length && messages.some((message) => message.role === 'tool');
      if (tools?.length) lastTools = tools;
      const offered = closing ? lastTools : tools;
      const toolChoice = closing ? { type: 'none' }
        : typeof choice === 'object' ? { type: 'tool', name: wireName(choice.name, ANTHROPIC_NAMES) }
        : choice === 'required' ? { type: 'any' }
        : choice === 'none' ? { type: 'none' }
        : choice || options.parallelToolCalls === false ? { type: 'auto' } : undefined;
      if (format && !format.schema) throw new Error('a JSON response format needs a schema');
      return {
        model,
        stream: true,
        max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
        system: systemText(messages) || undefined,
        messages: toMessages(messages),
        tools: offered?.length ? offered.map((tool) => (
          { name: wireName(tool.name, ANTHROPIC_NAMES), description: tool.description, input_schema: tool.inputSchema }
        )) : undefined,
        tool_choice: offered?.length && toolChoice ? {
          ...toolChoice,
          ...(options.parallelToolCalls === false && toolChoice.type !== 'none'
            ? { disable_parallel_tool_use: true } : {}),
        } : undefined,
        stop_sequences: options.stop,
        output_config: format && { format: { type: 'json_schema', schema: format.schema } },
      };
    },

    async read(events, request) {
      const blocks: any[] = [];
      const inputs: string[] = [];
      let content = '';
      let answeredBy = model;
      let stopReason: string | undefined;
      let usage: any = {};
      let ended = false;

      for await (const { data } of events) {
        const event = parseData(data);
        if (event.type === 'error') {
          throw new StreamError(`${event.error?.type}: ${event.error?.message}`, streamStatus(event.error?.type));
        }
        if (event.type === 'message_start') {
          answeredBy = event.message.model ?? answeredBy;
          usage = { ...event.message.usage };
        } else if (event.type === 'content_block_start') {
          blocks[event.index] = { ...event.content_block };
          inputs[event.index] = '';
        } else if (event.type === 'content_block_delta') {
          const { delta } = event;
          const block = blocks[event.index];
          if (delta.type === 'text_delta') {
            block.text += delta.text;
            content += delta.text;
            request.onText?.(delta.text);
          } else if (delta.type === 'input_json_delta') {
            inputs[event.index] += delta.partial_json;
          } else if (delta.type === 'thinking_delta') {
            block.thinking += delta.thinking;
          } else if (delta.type === 'signature_delta') {
            block.signature = delta.signature;
          }
        } else if (event.type === 'message_delta') {
          stopReason = event.delta.stop_reason ?? stopReason;
          usage = { ...usage, ...event.usage };
        } else if (event.type === 'message_stop') {
          ended = true;
          break;
        }
      }

      if (!ended) throw new StreamError(NO_END);
      const finishReason = FINISH[stopReason ?? ''];
      if (!finishReason) throw new StreamError(`the answer ended with the reason "${stopReason}"`);

      const toolCalls: ToolCall[] = [];
      blocks.forEach((block, index) => {
        // AI Connect's loop runs no call of a cut answer, and unfinished arguments cannot be read.
        if (block.type !== 'tool_use' || isCut(finishReason)) return;
        block.input = toolArguments(block.name, inputs[index] || block.input);
        toolCalls.push({
          id: block.id, name: ownName(block.name, request.tools, ANTHROPIC_NAMES), arguments: block.input,
        });
      });
      answers.set(turnKey(request.messages, content, toolCalls), blocks.filter((block) => (
        block.type === 'text' ? block.text : block.type !== 'tool_use' || !isCut(finishReason))));

      const cached = usage.cache_read_input_tokens ?? 0;
      return {
        message: { role: 'assistant', content, ...(toolCalls.length ? { toolCalls } : {}) },
        finishReason,
        model: answeredBy,
        usage: {
          inputTokens: (usage.input_tokens ?? 0) + cached + (usage.cache_creation_input_tokens ?? 0),
          outputTokens: usage.output_tokens ?? 0,
          cachedInputTokens: cached,
        },
      };
    },
  };
}
