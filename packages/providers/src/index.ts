// Native OpenAI, Anthropic and Gemini sessions for AI Connect's `runConversation`.
import type { ChatRequest, ChatResponse, ProviderSession } from '@tensorpass/aiconnect';
import { anthropic } from './anthropic.ts';
import { ProviderError, StreamError } from './common.ts';
import type { Adapter } from './common.ts';
import { gemini } from './gemini.ts';
import { openai } from './openai.ts';
import { openaiResponses } from './openaiResponses.ts';
import { sseEvents } from './sse.ts';

export { ProviderError } from './common.ts';

export const PROVIDERS = {
  openai,
  'openai-responses': openaiResponses,
  // OpenRouter sets aside the price of the longest answer the model can give, so without a limit it refuses a small balance.
  openrouter: (model: string, key: string, baseUrl = 'https://openrouter.ai/api/v1') => {
    const adapter = openai(model, key, baseUrl);
    return { ...adapter, body: (request) => adapter.body({ ...request, options: { maxTokens: 8192, ...request.options } }) };
  },
  anthropic,
  gemini,
} satisfies Record<string, (model: string, key: string, baseUrl?: string) => Adapter>;

export type ProviderName = keyof typeof PROVIDERS;

// The environment variable that holds each provider's key.
export const KEY_VARIABLES: Record<ProviderName, string> = {
  openai: 'OPENAI_API_KEY',
  'openai-responses': 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
};

export interface SessionConfig {
  provider: ProviderName;
  model: string;
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

const MESSAGE_LENGTH = 500;

// Google names the wait in the body, as a `google.rpc.RetryInfo` detail with a duration such as "36.5s":
// https://github.com/googleapis/googleapis/blob/master/google/rpc/error_details.proto
function retryDelay(details: unknown): number | undefined {
  const delay = Array.isArray(details) ? details.find((detail) => detail?.retryDelay)?.retryDelay : undefined;
  const seconds = Number.parseFloat(delay);
  return Number.isFinite(seconds) ? Math.ceil(seconds) : undefined;
}

export function createSession({ provider, model, apiKey, baseUrl, fetch: send = fetch }: SessionConfig): ProviderSession {
  const key = apiKey.trim();
  if (!key) throw new Error(`${provider}: the API key is empty`);
  const adapter: Adapter = PROVIDERS[provider](model, key, baseUrl);

  // Every message is cleared of the key before it is cut, since a provider or `fetch` may repeat it.
  const fail = (status: number, message: string, retryAfter?: number) => new ProviderError(
    provider, status, message.replaceAll(key, '[key]').slice(0, MESSAGE_LENGTH), retryAfter,
  );

  async function chat(request: ChatRequest): Promise<ChatResponse> {
    const { signal } = request;
    signal?.throwIfAborted();
    try {
      const response = await send(adapter.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...adapter.headers },
        body: JSON.stringify(adapter.body(request)),
        // A redirect would carry the key header to another host.
        redirect: 'error',
        signal,
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        let error: any;
        try {
          error = JSON.parse(text).error;
        } catch {
          // Not JSON: the body stands as the message.
        }
        // OpenRouter puts what the upstream provider said in `metadata.raw`:
        // https://openrouter.ai/docs/api/reference/errors-and-debugging
        const raw = typeof error?.metadata?.raw === 'string' ? `: ${error.metadata.raw}` : '';
        const message = typeof error?.message === 'string' ? `${error.message}${raw}` : undefined;
        const retryAfter = response.headers.get('retry-after');
        // The header holds seconds or a date.
        const seconds = retryAfter === null ? retryDelay(error?.details)
          : Number.isFinite(Number(retryAfter)) ? Number(retryAfter)
          : Math.max(0, Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000)) || undefined;
        throw fail(response.status, message ?? (text || `HTTP ${response.status}`), seconds);
      }
      if (!response.body) throw new StreamError('the answer has no body');
      request.onStart?.({ providerName: provider, model });
      const answer = await adapter.read(sseEvents(response.body), request);
      // An answer the caller stopped is not returned, even when all of it had already arrived.
      signal?.throwIfAborted();
      return answer;
    } catch (error) {
      if (signal?.aborted || error instanceof ProviderError) throw error;
      const { message, cause } = error as Error;
      const detail = cause instanceof Error ? `${message}: ${cause.message}` : message;
      throw fail(error instanceof StreamError ? error.status : 502, detail ?? String(error));
    }
  }

  return { providerId: provider, model, chat };
}
