// The model a command line names, as provider:model, with its key from the environment.

import { createSession, KEY_VARIABLES } from '@legacy2mcp/providers';
import type { ProviderName } from '@legacy2mcp/providers';
import type { ProviderSession } from '@tensorpass/aiconnect';

export function sessionFor(target: string): ProviderSession {
  const [name = '', ...rest] = target.split(':');
  const model = rest.join(':');
  const variable = KEY_VARIABLES[name as ProviderName];
  if (!variable || !model) throw new Error(`--model is a provider (${Object.keys(KEY_VARIABLES).join(', ')}), a colon, and the model id`);
  const apiKey = process.env[variable];
  if (!apiKey) throw new Error(`${variable} is not set`);
  // Any server that speaks OpenAI's format, such as a local gateway, as OpenAI's own SDK reads it.
  const baseUrl = name.startsWith('openai') ? process.env.OPENAI_BASE_URL : undefined;
  return createSession({ provider: name as ProviderName, model, apiKey, baseUrl });
}
