// Gemini streamGenerateContent (server-sent events).
// https://aistudio.google.com/api-reference/generate-content
// https://aistudio.google.com/docs/function-calling?generate-content=true
// Gemini 3 and later refuse a tool result whose call comes back without its thoughtSignature:
// https://aistudio.google.com/docs/thought-signatures?generate-content=true
import type { ChatMessage, FinishReason, ToolCall, Usage } from '@tensorpass/aiconnect';
import {
  GEMINI_NAMES, NO_END, StreamError, isFailure, ownName, parseData, systemText, textOnly, toolArguments, turnKey,
  wireName,
} from './common.ts';
import type { Adapter } from './common.ts';

// Marks the ids made here, which are not sent back to the API.
const LOCAL_ID = 'gemini_local_';
// The documented value for a call the API did not write, such as one from another model's history.
const NO_SIGNATURE = 'skip_thought_signature_validator';

const FILTERED = [
  'SAFETY', 'RECITATION', 'LANGUAGE', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'ESCALATION',
];
const FINISH: Record<string, FinishReason> = {
  STOP: 'stop', MAX_TOKENS: 'length', CONTINUATION: 'length',
  ...Object.fromEntries(FILTERED.map((reason) => [reason, 'contentFilter' as const])),
};

const sentId = (id: string) => (id.startsWith(LOCAL_ID) ? undefined : id);

export function gemini(
  model: string, key: string, baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
): Adapter {
  // The parts of each answer as they came, with their thought signatures.
  const answers = new Map<string, any[]>();

  function toContents(messages: ChatMessage[]): unknown[] {
    const contents: { role: string; parts: unknown[] }[] = [];
    let responses: unknown[] | undefined;
    for (const [index, message] of messages.entries()) {
      if (message.role === 'system') continue;
      if (message.role === 'tool') {
        if (!responses) contents.push({ role: 'user', parts: responses = [] });
        const result = textOnly(message.content);
        responses.push({ functionResponse: {
          id: sentId(message.toolCallId), name: wireName(message.name, GEMINI_NAMES),
          // `error` is the documented key of a call that failed.
          response: isFailure(result) ? { error: result } : { result },
        } });
        continue;
      }
      responses = undefined;
      if (message.role === 'user') {
        contents.push({ role: 'user', parts: [{ text: textOnly(message.content) }] });
        continue;
      }
      const parts = answers.get(turnKey(messages.slice(0, index), message.content, message.toolCalls)) ?? [
        ...(message.content ? [{ text: message.content }] : []),
        ...(message.toolCalls ?? []).map((call, index) => ({
          functionCall: { id: sentId(call.id), name: wireName(call.name, GEMINI_NAMES), args: call.arguments },
          ...(index === 0 ? { thoughtSignature: NO_SIGNATURE } : {}),
        })),
      ];
      if (parts.length) contents.push({ role: 'model', parts });
    }
    return contents;
  }

  return {
    url: `${baseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
    headers: { 'x-goog-api-key': key },

    // `parallelToolCalls` has no equivalent here.
    body({ messages, tools, options = {} }) {
      const { toolChoice: choice, responseFormat: format } = options;
      const system = systemText(messages);
      return {
        systemInstruction: system ? { parts: [{ text: system }] } : undefined,
        contents: toContents(messages),
        // `parametersJsonSchema` takes JSON Schema as it is, so no schema is rewritten.
        tools: tools?.length ? [{ functionDeclarations: tools.map((tool) => (
          {
            name: wireName(tool.name, GEMINI_NAMES), description: tool.description,
            parametersJsonSchema: tool.inputSchema,
          }
        )) }] : undefined,
        toolConfig: tools?.length && choice ? { functionCallingConfig: typeof choice === 'object'
          ? { mode: 'ANY', allowedFunctionNames: [wireName(choice.name, GEMINI_NAMES)] }
          : { mode: { auto: 'AUTO', none: 'NONE', required: 'ANY' }[choice] } } : undefined,
        generationConfig: {
          maxOutputTokens: options.maxTokens,
          temperature: options.temperature,
          topP: options.topP,
          stopSequences: options.stop,
          responseMimeType: format && 'application/json',
          responseJsonSchema: format?.schema,
        },
      };
    },

    async read(events, request) {
      const parts: any[] = [];
      const toolCalls: ToolCall[] = [];
      let content = '';
      let answeredBy = model;
      let finish: string | undefined;
      let blocked = false;
      let usage: Usage | undefined;

      for await (const { data } of events) {
        const chunk = parseData(data);
        if (chunk.error) throw new StreamError(chunk.error.message ?? 'the answer stopped', chunk.error.code);
        answeredBy = chunk.modelVersion ?? answeredBy;
        const counts = chunk.usageMetadata;
        if (counts) {
          usage = {
            inputTokens: counts.promptTokenCount ?? 0,
            outputTokens: (counts.candidatesTokenCount ?? 0) + (counts.thoughtsTokenCount ?? 0),
            cachedInputTokens: counts.cachedContentTokenCount ?? 0,
          };
        }
        blocked ||= Boolean(chunk.promptFeedback?.blockReason);
        const candidate = chunk.candidates?.[0];
        for (const part of candidate?.content?.parts ?? []) {
          parts.push(part);
          if (part.functionCall) {
            const { id, name, args } = part.functionCall;
            toolCalls.push({
              id: id || `${LOCAL_ID}${crypto.randomUUID()}`, name: ownName(name, request.tools, GEMINI_NAMES),
              arguments: toolArguments(name, args ?? {}),
            });
          } else if (part.text && !part.thought) {
            content += part.text;
            request.onText?.(part.text);
          }
        }
        finish = candidate?.finishReason ?? finish;
      }

      // The stream has no closing event: the finish reason is its end marker.
      if (!finish && !blocked) throw new StreamError(NO_END);
      const reason = finish ? FINISH[finish] : 'contentFilter';
      if (!reason) throw new StreamError(`the answer ended with the reason "${finish}"`);
      answers.set(turnKey(request.messages, content, toolCalls), parts);
      return {
        message: { role: 'assistant', content, ...(toolCalls.length ? { toolCalls } : {}) },
        finishReason: reason === 'stop' && toolCalls.length ? 'toolCalls' : reason,
        model: answeredBy,
        usage,
      };
    },
  };
}
