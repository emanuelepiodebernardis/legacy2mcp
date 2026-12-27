import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, test } from 'node:test';
import { createChatGuard, finalAnswer, runConversation } from '@tensorpass/aiconnect';
import type { ChatMessage, ChatRequest, ChatResponse, ProviderSession, ToolSource } from '@tensorpass/aiconnect';
import { CASES } from './cases.ts';
import { ProviderError, createSession } from './index.ts';
import type { ProviderName } from './index.ts';
import { matrix, probe } from './probe.ts';

const KEY = 'sk-test-secret-123';
const ITALIAN = 'Perché così 🚀';

interface Call { id?: string; name: string; fragments: string[] }
interface Turn { text?: string[]; calls?: Call[]; finish?: 'stop' | 'length' | 'tools' }

type Handler = (body: any, response: ServerResponse, url: string, headers: Record<string, unknown>) => unknown;
let handler: Handler;

const server = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request.setEncoding('utf8')) body += chunk;
  await handler(JSON.parse(body), response, request.url!, request.headers);
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
after(() => {
  server.closeAllConnections();
  server.close();
});
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const event = (data: unknown, name?: string) => (
  `${name ? `event: ${name}\r\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\r\n\r\n`
);

// Sends the stream in pieces of a few bytes, which cuts events, CRLF pairs and UTF-8 characters.
async function play(response: ServerResponse, stream: string, close = true) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const bytes = Buffer.from(stream);
  for (let at = 0; at < bytes.length; at += 7) {
    response.write(bytes.subarray(at, at + 7));
    if (at % 140 === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  if (close) response.end();
}

// The documented stream of each provider for one answer. `end: false` leaves out its end marker.
const FORMATS: Record<'openai' | 'openai-responses' | 'anthropic' | 'gemini', (turn: Turn, end?: boolean) => string> = {
  openai({ text = [], calls = [], finish = calls.length ? 'tools' : 'stop' }, end = true) {
    const chunk = (delta: unknown, reason: string | null = null) => (
      event({ model: 'm', choices: [{ index: 0, delta, finish_reason: reason }] })
    );
    let stream = ': comment\r\n\r\n' + chunk({ role: 'assistant' });
    for (const content of text) stream += chunk({ content });
    calls.forEach((call, index) => {
      stream += chunk({ tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.name } }] });
    });
    // The argument fragments of parallel calls arrive interleaved, told apart by their index.
    const longest = Math.max(0, ...calls.map((call) => call.fragments.length));
    for (let i = 0; i < longest; i += 1) {
      calls.forEach((call, index) => {
        if (i < call.fragments.length) {
          stream += chunk({ tool_calls: [{ index, function: { arguments: call.fragments[i] } }] });
        }
      });
    }
    if (!end) return stream;
    return stream + chunk({}, finish === 'tools' ? 'tool_calls' : finish) + event('[DONE]');
  },

  'openai-responses'({ text = [], calls = [], finish = calls.length ? 'tools' : 'stop' }, end = true) {
    const send = (data: { type: string } & Record<string, unknown>) => event(data, data.type);
    let index = 0;
    const item = (added: object, deltas: object[], done: object) => {
      const output_index = index++;
      return [
        send({ type: 'response.output_item.added', output_index, item: added }),
        ...deltas.map((delta: any) => send({ output_index, ...delta })),
        send({ type: 'response.output_item.done', output_index, item: done }),
      ].join('');
    };
    const reasoning = { type: 'reasoning', id: 'rs_1', summary: [] };
    let stream = send({ type: 'response.created', response: { model: 'm', status: 'in_progress' } })
      + item(reasoning, [], { ...reasoning, encrypted_content: 'enc-o' });
    if (text.length) {
      const message = { type: 'message', id: 'msg_1', role: 'assistant', phase: 'commentary' };
      stream += item(message, text.map((delta) => ({ type: 'response.output_text.delta', delta })),
        { ...message, content: [{ type: 'output_text', text: text.join('') }] });
    }
    for (const call of calls) {
      const head = { type: 'function_call', id: `fc_${call.id}`, call_id: call.id, name: call.name };
      stream += item({ ...head, arguments: '' },
        call.fragments.map((delta) => ({ type: 'response.function_call_arguments.delta', delta })),
        { ...head, arguments: call.fragments.join('') });
    }
    if (!end) return stream;
    const status = finish === 'length' ? 'incomplete' : 'completed';
    return stream + send({
      type: `response.${status}`,
      response: {
        model: 'm', status, incomplete_details: finish === 'length' ? { reason: 'max_output_tokens' } : null,
        usage: { input_tokens: 3, output_tokens: 5 },
      },
    });
  },

  anthropic({ text = [], calls = [], finish = calls.length ? 'tools' : 'stop' }, end = true) {
    const send = (data: { type: string } & Record<string, unknown>) => event(data, data.type);
    const block = (index: number, content_block: unknown, deltas: unknown[]) => [
      send({ type: 'content_block_start', index, content_block }),
      ...deltas.map((delta) => send({ type: 'content_block_delta', index, delta })),
      send({ type: 'content_block_stop', index }),
    ].join('');
    let stream = send({ type: 'message_start', message: { model: 'm', usage: { input_tokens: 3 } } })
      + send({ type: 'ping' })
      + block(0, { type: 'thinking', thinking: '', signature: '' }, [{ type: 'signature_delta', signature: 'sig-a' }])
      + block(1, { type: 'text', text: '' }, text.map((piece) => ({ type: 'text_delta', text: piece })));
    calls.forEach((call, index) => {
      stream += block(index + 2, { type: 'tool_use', id: call.id, name: call.name, input: {} },
        call.fragments.map((partial_json) => ({ type: 'input_json_delta', partial_json })));
    });
    if (!end) return stream;
    const stop_reason = { stop: 'end_turn', length: 'max_tokens', tools: 'tool_use' }[finish];
    return stream + send({ type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: 5 } })
      + send({ type: 'message_stop' });
  },

  gemini({ text = [], calls = [], finish = 'stop' }, end = true) {
    const chunk = (parts: unknown[], finishReason?: string) => (
      event({ modelVersion: 'm', candidates: [{ content: { role: 'model', parts }, finishReason }] })
    );
    let stream = text.map((piece) => chunk([{ text: piece }])).join('');
    // No ids, and only the first of parallel calls is signed.
    if (calls.length) {
      stream += chunk(calls.map((call, index) => ({
        functionCall: { name: call.name, args: JSON.parse(call.fragments.join('')) },
        ...(index === 0 ? { thoughtSignature: 'sig-g' } : {}),
      })));
    }
    return end ? stream + chunk([{ text: '' }], finish === 'length' ? 'MAX_TOKENS' : 'STOP') : stream;
  },
};

const WEATHER = {
  name: 'get_weather',
  description: 'Weather of a city.',
  inputSchema: { type: 'object', properties: { city: { type: ['string', 'null'] } }, required: ['city'] },
};

const TWO_CALLS: Call[] = [
  { id: 'a1', name: 'get_weather', fragments: ['{"ci', 'ty":"Ro', 'me"}'] },
  { id: 'b2', name: 'get_weather', fragments: ['{"city":', '"Oslo"}'] },
];

const session = (provider: ProviderName) => createSession({ provider, model: 'm', apiKey: KEY, baseUrl });
const ask: ChatMessage[] = [{ role: 'user', content: 'weather?' }];

async function failure(promise: Promise<unknown>): Promise<ProviderError> {
  const error = await promise.then(() => assert.fail('resolved'), (reason: unknown) => reason);
  assert.ok(error instanceof ProviderError, String(error));
  assert.ok(!`${error.message}${error.stack}${JSON.stringify(error)}`.includes(KEY), 'the key is in the error');
  return error;
}

for (const name of ['openai', 'openai-responses', 'anthropic', 'gemini'] as const) {
  const format = FORMATS[name];

  describe(name, () => {
    test('streams text cut inside multi byte characters; the key is in a header only', async () => {
      handler = (_body, response, url, headers) => {
        assert.ok(!url.includes(KEY));
        assert.ok(Object.values(headers).some((value) => String(value).includes(KEY)));
        return play(response, format({ text: ['Ciao. ', ITALIAN] }));
      };
      const pieces: string[] = [];
      const answer = await session(name).chat({ messages: ask, onText: (delta) => pieces.push(delta) });
      assert.equal(answer.message.content, `Ciao. ${ITALIAN}`);
      assert.deepEqual(pieces, ['Ciao. ', ITALIAN]);
      assert.equal(answer.finishReason, 'stop');
    });

    test('reads one tool call', async () => {
      handler = (_body, response) => play(response, format({ calls: TWO_CALLS.slice(0, 1) }));
      const { message, finishReason } = await session(name).chat({ messages: ask, tools: [WEATHER] });
      assert.equal(finishReason, 'toolCalls');
      assert.deepEqual(message.toolCalls!.map((call) => [call.name, call.arguments]), [['get_weather', { city: 'Rome' }]]);
    });

    test('keeps parallel calls apart, with distinct ids', async () => {
      handler = (_body, response) => play(response, format({ calls: TWO_CALLS }));
      const { message, finishReason } = await session(name).chat({ messages: ask, tools: [WEATHER] });
      assert.equal(finishReason, 'toolCalls');
      assert.deepEqual(message.toolCalls!.map((call) => call.arguments), [{ city: 'Rome' }, { city: 'Oslo' }]);
      assert.equal(new Set(message.toolCalls!.map((call) => call.id)).size, 2);
    });

    test('maps the token limit to length', async () => {
      handler = (_body, response) => play(response, format({ text: ['Once'], finish: 'length' }));
      assert.equal((await session(name).chat({ messages: ask })).finishReason, 'length');
    });

    test('refuses a stream cut before its end', async () => {
      handler = (_body, response) => play(response, format({ text: ['Half an ans'] }, false));
      assert.match((await failure(session(name).chat({ messages: ask }))).message, /end marker/);
    });

    test('throws on an error sent mid stream', async () => {
      const error = { message: `overloaded ${KEY}`, type: 'overloaded_error', code: 503 };
      // The Responses API's error event is flat, and its code is a string.
      const sent = name === 'anthropic' ? { type: 'error', error }
        : name === 'openai-responses' ? { type: 'error', code: 'server_error', message: error.message }
        : { error };
      handler = (_body, response) => play(response, format({ text: ['Half'] }, false)
        + event(sent, 'type' in sent ? sent.type : undefined));
      const thrown = await failure(session(name).chat({ messages: ask }));
      assert.equal(thrown.status, name === 'anthropic' ? 529 : name === 'openai-responses' ? 502 : 503);
      assert.match(thrown.message, /overloaded \[key\]/);
    });

    test('reports 429 with Retry-After, the message cut and without the key', async () => {
      handler = (_body, response) => {
        response.writeHead(429, { 'retry-after': '7' });
        response.end(JSON.stringify({ error: { message: `slow down ${KEY} ${'x'.repeat(900)}` } }));
      };
      const error = await failure(session(name).chat({ messages: ask }));
      assert.deepEqual([error.provider, error.status, error.retryAfter, error.message.length], [name, 429, 7, 500]);
    });

    test('keeps the key out of an error that fetch writes', async () => {
      const broken = createSession({
        provider: name, model: 'm', apiKey: KEY,
        fetch: async () => { throw new TypeError(`invalid header value ${KEY}`); },
      });
      await failure(broken.chat({ messages: ask }));
    });

    test('aborts mid stream', async () => {
      handler = (_body, response) => play(response, format({ text: ['one', 'two'] }, false), false);
      const stop = new AbortController();
      await assert.rejects(
        session(name).chat({ messages: ask, signal: stop.signal, onText: () => stop.abort() }),
        { name: 'AbortError' },
      );
    });

    if (name !== 'gemini') {
      test('refuses tool arguments that are not a JSON object', async () => {
        handler = (_body, response) => play(response, format({
          calls: [{ id: 'a1', name: 'get_weather', fragments: ['[1]'] }],
        }));
        assert.match((await failure(session(name).chat({ messages: ask }))).message, /not a JSON object/);
      });
    }

    test('runs a guarded AI Connect conversation through a tool round trip', async () => {
      const bodies: any[] = [];
      handler = (body, response) => {
        bodies.push(body);
        return play(response, format(bodies.length === 1
          ? { calls: TWO_CALLS }
          : { text: ['Sun in Rome, ', 'snow in Oslo.'] }));
      };
      const called: unknown[] = [];
      const tools: ToolSource = {
        listTools: async () => [WEATHER],
        callTool: async (_name, args) => {
          called.push(args.city);
          return `weather of ${args.city}`;
        },
      };
      const added = await runConversation({
        session: session(name),
        messages: [{ role: 'system', content: 'You report weather.' }, ...ask],
        tools,
        guard: createChatGuard(),
        // Two steps, so the second is the last one and offers no tools.
        maxSteps: 2,
      });
      assert.deepEqual(called, ['Rome', 'Oslo']);
      assert.equal(finalAnswer(added)?.content, 'Sun in Rome, snow in Oslo.');

      const sent = JSON.stringify(bodies[1]);
      assert.match(sent, /weather of Rome/);
      if (name === 'openai') {
        assert.deepEqual(bodies[1].messages.slice(-2).map((message: any) => message.tool_call_id), ['a1', 'b2']);
      } else if (name === 'openai-responses') {
        assert.equal(bodies[1].store, false);
        assert.match(bodies[1].instructions, /You report weather/);
        assert.deepEqual(bodies[1].input.slice(-5).map((item: any) => [item.type, item.call_id ?? item.encrypted_content]), [
          ['reasoning', 'enc-o'],
          ['function_call', 'a1'], ['function_call', 'b2'],
          ['function_call_output', 'a1'], ['function_call_output', 'b2'],
        ]);
      } else if (name === 'anthropic') {
        const [assistant, results] = bodies[1].messages.slice(-2);
        assert.deepEqual(assistant.content[0], { type: 'thinking', thinking: '', signature: 'sig-a' });
        assert.deepEqual(results.content.map((block: any) => block.tool_use_id), ['a1', 'b2']);
        assert.deepEqual(bodies[1].tools, bodies[0].tools);
        assert.deepEqual(bodies[1].tool_choice, { type: 'none' });
      } else {
        const [turn, results] = bodies[1].contents.slice(-2);
        assert.deepEqual(turn.parts.map((part: any) => part.thoughtSignature).filter(Boolean), ['sig-g']);
        assert.equal(results.parts.length, 2);
        // Ids made here are not sent to the API.
        assert.ok(results.parts.every((part: any) => !('id' in part.functionResponse)));
        assert.deepEqual(bodies[0].tools[0].functionDeclarations[0].parametersJsonSchema, WEATHER.inputSchema);
      }
    });
  });
}

test('the probe reports a provider with no key as not run', async () => {
  const results = await probe(['openai:x', 'gemini:y'], {}, async () => assert.fail('called'));
  assert.ok(results.length > 0 && results.every((result) => result.status === 'not run'));
  assert.match(matrix(results), /GEMINI_API_KEY is not set/);
});

test('the probe fails a case with its reason', async () => {
  handler = (_body, response) => play(response, FORMATS.openai({ text: ['nope'] }));
  const results = await probe(['openai:x'], { OPENAI_API_KEY: KEY }, (_url, init) => fetch(baseUrl, init));
  assert.equal(results[0]?.status, 'fail');
  assert.match(results[0]!.reason!, /nope/);
});

test('the probe sends OPENAI_BASE_URL to OpenAI only and names who answered', async () => {
  const urls: string[] = [];
  handler = (_body, response) => play(response, FORMATS.openai({ text: ['pong'] }));
  const results = await probe(
    ['openai:x', 'anthropic:y'],
    { OPENAI_API_KEY: KEY, ANTHROPIC_API_KEY: KEY, OPENAI_BASE_URL: 'https://gateway.test/v1' },
    (url, init) => {
      urls.push(String(url));
      return fetch(baseUrl, init);
    },
  );
  assert.deepEqual([...new Set(urls)],
    ['https://gateway.test/v1/chat/completions', 'https://api.anthropic.com/v1/messages']);
  assert.deepEqual(results[0]?.answeredBy, ['m']);
  assert.match(matrix(results), /answered by: openai:x: m/);
});

for (const provider of ['openai', 'openai-responses', 'anthropic'] as const) {
  test(`${provider}: a call cut by the token limit is dropped and the answer reads as cut`, async () => {
    handler = (_body, response) => play(response, FORMATS[provider]({
      text: ['Looking'], calls: [{ id: 'c1', name: 'get_weather', fragments: ['{"city": "Ro'] }], finish: 'length',
    }));
    const session = createSession({ provider, model: 'm', apiKey: KEY, baseUrl });
    const { message, finishReason } = await session.chat({ messages: [{ role: 'user', content: 'x' }] });
    assert.equal(finishReason, 'length');
    assert.equal(message.content, 'Looking');
    assert.equal(message.toolCalls, undefined);
  });
}

const DOTTED = { name: 'orders.list', description: 'Lists orders.', inputSchema: { type: 'object' } };

// The body each provider gets for a request, from a fake server that answers `stream`.
async function sentBody(provider: ProviderName, request: Parameters<ReturnType<typeof session>['chat']>[0]) {
  let sent: any;
  handler = (body, response) => {
    sent = body;
    return play(response, FORMATS[provider as keyof typeof FORMATS]({ text: ['ok'] }));
  };
  await session(provider).chat(request);
  return sent;
}

// MCP allows dots in a tool name; OpenAI and Anthropic refuse them.
for (const provider of ['openai', 'openai-responses', 'anthropic'] as const) {
  test(`${provider}: a dotted tool name is sent in a form the API takes and comes back as it was`, async () => {
    let wire = '';
    handler = (body, response) => {
      wire = body.tools[0].function?.name ?? body.tools[0].name;
      return play(response, FORMATS[provider]({ calls: [{ id: 'c1', name: wire, fragments: ['{}'] }] }));
    };
    const { message } = await session(provider).chat({ messages: ask, tools: [DOTTED] });
    assert.match(wire, /^[a-zA-Z0-9_-]{1,64}$/);
    assert.equal(message.toolCalls![0]!.name, 'orders.list');
    // A call replayed from the history goes under the same name, also in a new session.
    const body = await sentBody(provider, {
      messages: [...ask, message, { role: 'tool', toolCallId: 'c1', name: 'orders.list', content: '1' }],
      tools: [DOTTED], options: { toolChoice: { name: 'orders.list' } },
    });
    const sent = JSON.stringify(body);
    assert.ok(!sent.includes('orders.list'), sent);
    assert.ok(sent.split(`"${wire}"`).length > 3, sent);
  });
}

test('gemini: keeps a dotted name and replaces only what it refuses', async () => {
  const body = await sentBody('gemini', { messages: ask, tools: [DOTTED, { ...DOTTED, name: 'a/b c' }] });
  const [dotted, other] = body.tools[0].functionDeclarations.map((declaration: any) => declaration.name);
  assert.equal(dotted, 'orders.list');
  assert.match(other, /^[a-zA-Z0-9_.:-]{1,128}$/);
});

const failedHistory = (content: string): ChatMessage[] => [
  ...ask,
  { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'get_weather', arguments: {} }] },
  { role: 'tool', toolCallId: 'c1', name: 'get_weather', content },
];

// The words AI Connect's loop writes for a failed call, bare and inside the guard's envelope.
for (const content of ['Tool error: boom', '<tool-result-0a1b>\nTool error: boom\n</tool-result-0a1b>']) {
  test(`anthropic and gemini mark a failed tool result: ${content.slice(0, 5)}`, async () => {
    const claude = await sentBody('anthropic', { messages: failedHistory(content), tools: [WEATHER] });
    assert.equal(claude.messages.at(-1).content[0].is_error, true);
    const google = await sentBody('gemini', { messages: failedHistory(content), tools: [WEATHER] });
    assert.deepEqual(google.contents.at(-1).parts[0].functionResponse.response, { error: content });
    const fine = await sentBody('anthropic', { messages: failedHistory('sunny'), tools: [WEATHER] });
    assert.ok(!('is_error' in fine.messages.at(-1).content[0]));
  });
}

for (const provider of ['openai', 'openai-responses', 'anthropic'] as const) {
  test(`${provider}: a filter that stops in the middle of a call gives contentFilter, not an error`, async () => {
    const calls = [{ id: 'c1', name: 'get_weather', fragments: ['{"city": "Ro'] }];
    let stream = FORMATS[provider]({ text: ['No'], calls, finish: 'length' });
    stream = provider === 'openai' ? stream.replace('"length"', '"content_filter"')
      : provider === 'anthropic' ? stream.replace('"max_tokens"', '"refusal"')
      : stream.replace('"max_output_tokens"', '"content_filter"');
    handler = (_body, response) => play(response, stream);
    const { message, finishReason } = await session(provider).chat({ messages: ask });
    assert.equal(finishReason, 'contentFilter');
    assert.equal(message.toolCalls, undefined);
  });
}

test('a rate limit sent inside a stream reads as 429', async () => {
  const sent = {
    openai: event({ error: { code: 'rate_limit_exceeded', message: 'slow' } }),
    'openai-responses': event({ type: 'error', code: 'rate_limit_exceeded', message: 'slow' }, 'error'),
    anthropic: event({ type: 'error', error: { type: 'rate_limit_error', message: 'slow' } }, 'error'),
  };
  for (const [provider, stream] of Object.entries(sent)) {
    handler = (_body, response) => play(response, stream);
    assert.equal((await failure(session(provider as ProviderName).chat({ messages: ask }))).status, 429, provider);
  }
});

test('gemini: reads the retry delay from the error body, since it sends no Retry-After', async () => {
  handler = (_body, response) => {
    response.writeHead(429);
    response.end(JSON.stringify({ error: { message: 'quota', details: [
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '36.5s' },
    ] } }));
  };
  assert.equal((await failure(session('gemini').chat({ messages: ask }))).retryAfter, 37);
});

test('openrouter: the message of the upstream provider is kept, without the key', async () => {
  handler = (_body, response) => {
    response.writeHead(400);
    response.end(JSON.stringify({ error: { message: 'Provider returned error', metadata: { raw: `bad ${KEY}` } } }));
  };
  assert.match((await failure(session('openrouter').chat({ messages: ask }))).message, /returned error: bad \[key\]/);
});

test('openrouter: reasoning_details go back unchanged with the calls they came with', async () => {
  const delta = (value: object) => event({ choices: [{ delta: value }] });
  const stream = delta({ reasoning_details: [{ type: 'reasoning.text', text: 'Think ', index: 0 }] })
    + delta({ reasoning_details: [{ type: 'reasoning.text', text: 'more', signature: 's1', index: 0 }] })
    + delta({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'enc' }] })
    + delta({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'get_weather', arguments: '{}' } }] })
    + event({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) + event('[DONE]');
  const bodies: any[] = [];
  handler = (body, response) => {
    bodies.push(body);
    return play(response, bodies.length === 1 ? stream : FORMATS.openai({ text: ['ok'] }));
  };
  const router = session('openrouter');
  const { message } = await router.chat({ messages: ask, tools: [WEATHER] });
  await router.chat({ messages: [...ask, message, { role: 'tool', toolCallId: 'c1', name: 'get_weather', content: 'x' }] });
  assert.deepEqual(bodies[1].messages[1].reasoning_details, [
    { type: 'reasoning.text', text: 'Think more', signature: 's1', index: 0 },
    { type: 'reasoning.encrypted', data: 'enc' },
  ]);
});

test('openai: calls without an index, as some compatible servers send them, stay apart', async () => {
  const delta = (value: object) => event({ choices: [{ delta: { tool_calls: [value] } }] });
  handler = (_body, response) => play(response,
    delta({ id: 'a', function: { name: 'get_weather', arguments: '{"city":' } })
    + delta({ function: { arguments: '"Rome"}' } })
    + delta({ id: 'b', function: { name: 'get_weather', arguments: ' ' } })
    + event({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) + event('[DONE]'));
  const { message } = await session('openai').chat({ messages: ask, tools: [WEATHER] });
  assert.deepEqual(message.toolCalls!.map((call) => [call.id, call.arguments]), [['a', { city: 'Rome' }], ['b', {}]]);
});

test('openai: an object schema without properties gets an empty list of them', async () => {
  const chat = await sentBody('openai', { messages: ask, tools: [DOTTED] });
  assert.deepEqual(chat.tools[0].function.parameters, { type: 'object', properties: {} });
  const responses = await sentBody('openai-responses', { messages: ask, tools: [DOTTED] });
  assert.deepEqual(responses.tools[0].parameters, { type: 'object', properties: {} });
});

test('anthropic: white space before a call is not sent as a text block, which the API refuses', async () => {
  const history = failedHistory('sunny');
  history[1] = { ...history[1]!, content: '\n\n' } as ChatMessage;
  const body = await sentBody('anthropic', { messages: history, tools: [WEATHER] });
  assert.deepEqual(body.messages[1].content.map((block: any) => block.type), ['tool_use']);
});

// A session that plays the given answers in order, keeping the requests it got.
function fake(...answers: (Partial<ChatResponse['message']> | Error)[]) {
  const requests: ChatRequest[] = [];
  const played: ProviderSession = {
    providerId: 'fake',
    model: 'm',
    async chat(request) {
      requests.push(request);
      const next = answers[requests.length - 1]!;
      if (next instanceof Error) throw next;
      const message = { role: 'assistant' as const, content: '', ...next };
      return { message, finishReason: message.toolCalls ? 'toolCalls' : 'stop', model: 'm' };
    },
  };
  return { played, requests };
}
const called = (name: string, ...args: Record<string, unknown>[]) => ({
  toolCalls: args.map((one, index) => ({ id: `c${index}`, name, arguments: one })),
});

const rome = { name: 'Rome', country: 'IT' };
const DIFFERENCES: Record<string, { passes: Parameters<typeof fake>; fails: Parameters<typeof fake> }> = {
  'dotted tool name': {
    passes: [called('orders.count', {})],
    fails: [called('orders_count', {})],
  },
  'forced tool choice': {
    passes: [called('get_weather', { city: 'Rome' })],
    fails: [new Error('tool_choice: type "tool" and "any" are not supported for this model.')],
  },
  'referenced schema': {
    passes: [called('get_route', { from: rome, to: { name: 'Oslo', country: 'NO' } })],
    fails: [called('get_route', { from: 'Rome', to: 'Oslo' })],
  },
  'nested arguments': {
    passes: [called('add_items', { items: [{ sku: 'A1', quantity: 2 }, { sku: 'B7', quantity: 5 }] })],
    fails: [called('add_items', { items: '[{"sku":"A1","quantity":2},{"sku":"B7","quantity":5}]' })],
  },
  'parallel results round trip': {
    passes: [called('get_code', { city: 'Rome' }, { city: 'Oslo' }), { content: 'Rome KT81, Oslo WM36.' }],
    fails: [called('get_code', { city: 'Rome' }, { city: 'Oslo' }), { content: 'Both are KT81.' }],
  },
};

for (const [name, { passes, fails }] of Object.entries(DIFFERENCES)) {
  test(`case "${name}" passes on a right answer and fails on a wrong one`, async () => {
    const found = CASES.find((one) => one.name === name)!;
    await found.run(fake(...passes).played, AbortSignal.timeout(1000));
    await assert.rejects(found.run(fake(...fails).played, AbortSignal.timeout(1000)));
  });
}

test('the parallel results go back in the order of their calls', async () => {
  const { played, requests } = fake(...DIFFERENCES['parallel results round trip']!.passes);
  await CASES.find((one) => one.name === 'parallel results round trip')!.run(played, AbortSignal.timeout(1000));
  assert.deepEqual(requests[1]!.messages.slice(-2).map((message: any) => [message.toolCallId, message.content]),
    [['c0', 'KT81'], ['c1', 'WM36']]);
});

test('the probe runs each case n times and counts the passes', async () => {
  let asked = 0;
  // Every fifth answer of the first case is wrong.
  handler = (_body, response) => play(response, FORMATS.openai({ text: [++asked === 5 ? 'no' : 'pong'] }));
  const results = await probe(['openai:x'], { OPENAI_API_KEY: KEY }, (_url, init) => fetch(baseUrl, init), 5);
  assert.deepEqual([results[0]!.status, results[0]!.passes, results[0]!.runs], ['fail', 4, 5]);
  assert.match(results[0]!.reason!, /"no"/);
  assert.match(matrix(results), /streamed text\s+4\/5/);
  assert.equal(results.length, CASES.length);
});

test('two answers with the same words keep their own thinking', async () => {
  const bodies: any[] = [];
  handler = (body, response) => {
    bodies.push(body);
    return play(response, FORMATS.anthropic({ text: ['Yes.'] }).replaceAll('sig-a', `sig-${bodies.length}`));
  };
  const one = session('anthropic');
  const messages: any[] = [];
  for (const question of ['Open today?', 'And tomorrow?', 'Thanks']) {
    messages.push({ role: 'user', content: question });
    messages.push((await one.chat({ messages })).message);
  }
  assert.deepEqual(bodies[2].messages.filter((m: any) => m.role === 'assistant').map((m: any) => m.content[0].signature), ['sig-1', 'sig-2']);
});

test('openrouter: an answer has a limit, since without one a small balance is refused; openai keeps its own', async () => {
  const sent: unknown[] = [];
  handler = (body, response) => {
    sent.push(body.max_completion_tokens);
    return play(response, FORMATS.openai({ text: ['ok'] }));
  };
  await session('openrouter').chat({ messages: ask });
  await session('openrouter').chat({ messages: ask, options: { maxTokens: 16 } });
  await session('openai').chat({ messages: ask });
  assert.deepEqual(sent, [8192, 16, undefined]);
});
