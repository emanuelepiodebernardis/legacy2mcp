# @legacy2mcp/providers

**Does my tool-calling loop behave the same on OpenAI, Anthropic, Gemini and OpenRouter?** `probe` runs the
same cases on each model, with a deterministic check for each, and prints where they differ:

```sh
node packages/providers/src/probe.ts --models openai:<model>,anthropic:<model>,gemini:<model> --repeat 5
```

The one run on a real model so far ([result](results/2026-12-27-gateway.json)): the `openai` adapter through a
gateway, answered by Nemotron 3.5 Lightning 30B, one run of each case, with the 8 cases that existed then.

```
case                            openai:gateway
streamed text                   pass
enum argument                   pass
parallel tool calls             pass
tool result round trip          pass
optional and nullable argument  fail
token limit                     pass
non ASCII text                  pass
abort mid stream                pass

fail: openai:gateway, optional and nullable argument: note is not null: {"name":"Ada","note":"None"}
```

With several models there is one column each. With `--repeat n` a cell reads as passes over runs, such as
`4/5`, since one run of a model says little; the reason shown is that of the first failure.

## Sessions

Under the probe are native, streaming, tool-calling sessions behind AI Connect's `ProviderSession`, so
`runConversation` runs in Node on real models. OpenAI has two adapters: `openai` (Chat Completions) and
`openai-responses` (Responses API, stateless with `store: false`). OpenRouter goes through the Chat
Completions one. No dependency beyond `@tensorpass/aiconnect` types; requests use `fetch`.

```ts
import { runConversation } from '@tensorpass/aiconnect';
import { createSession } from '@legacy2mcp/providers';

const session = createSession({ provider: 'anthropic', model, apiKey: process.env.ANTHROPIC_API_KEY! });
const added = await runConversation({ session, messages, tools });
```

`createSession` also takes `baseUrl` and `fetch`. HTTP and stream failures throw
`ProviderError { provider, status, message, retryAfter? }`; the API key is only sent in a header and is
removed from error messages. A stream that ends without its end marker throws.

What the adapters smooth over:

- A tool name the API refuses, such as the dotted names MCP allows, is renamed on the way out and given back
  as it was.
- A failed tool result is flagged as such to Anthropic (`is_error`) and Gemini (`error`).
- Thinking blocks, reasoning items, OpenRouter's `reasoning_details` and Gemini's thought signatures go back
  with the tool results.
- A tool without arguments reaches OpenAI with an empty `properties`.

## Probe

Keys come from `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` and `OPENROUTER_API_KEY`. A model
whose key is missing is reported as `not run`. `openai` and `openai-responses` share `OPENAI_API_KEY`, and
`OPENAI_BASE_URL`, when set, replaces the address of those two only. The models named in the answers are
printed under the matrix. `--json <file>` saves the results. The exit code is 0 only when every run of every
case passes.

The cases are in [`src/cases.ts`](src/cases.ts); those about a difference between providers link the report
it comes from.

## Tests

```sh
node --test "packages/providers/**/*.test.ts"
```

## Limits

- OpenAI, Anthropic, Gemini and OpenRouter themselves have not been called: the adapters are tested against
  local servers that play the documented formats. The only real run is the one above, where an earlier run
  also got one tool call where two were asked for.
- No retries. `ProviderError` carries the status and, when the provider names it, the wait.
- Tool schemas are passed as they are, apart from the empty `properties`. A schema an API refuses fails the
  request.
- A forced tool choice (`required` or a named tool) is passed on. Anthropic says its newest models refuse
  it ([docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools#forcing-tool-use)).
- OpenAI says some reasoning models take no function calls on Chat Completions
  ([guide](https://developers.openai.com/api/docs/guides/reasoning)): use `openai-responses` for them.
- Anthropic, Gemini and `openai-responses` receive every system message as one system prompt, also one that
  stood in the middle of the conversation.
- It does not test AI Wallet's connectors, whose code is not public.
- Messages carry text only: image and file parts throw.
- `openai-responses`: the API has no stop sequences, so `stop` throws. `maxTokens` below 16 is refused by
  the API. Tools are sent with `strict: false`.
- Anthropic: `temperature` and `topP` are not sent (API version 2026-10-21 refuses them). A JSON response
  format needs a schema.
- Gemini: `parallelToolCalls` has no equivalent. Google documents `temperature` and `topP` as ignored by
  its newer models.
- What goes back to a provider unchanged lives in the session. A conversation replayed into a new session
  goes without it.
