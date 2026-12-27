// The cases the probe runs on every provider. Each check is deterministic: no model judges another.
import type { ChatMessage, ChatResponse, ProviderSession, ToolDefinition } from '@tensorpass/aiconnect';

export interface Case {
  name: string;
  // Resolves when the case passes and throws the reason when it does not.
  run(session: ProviderSession, signal: AbortSignal): Promise<void>;
}

const user = (content: string): ChatMessage => ({ role: 'user', content });

const tool = (name: string, description: string, properties: object, required: string[]): ToolDefinition => ({
  name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
});

const WEATHER = tool('get_weather', 'Current weather of one city.', { city: { type: 'string' } }, ['city']);

function expect(passed: unknown, reason: string): asserts passed {
  if (!passed) throw new Error(reason);
}

function calls(response: ChatResponse, count: number) {
  const made = response.message.toolCalls ?? [];
  expect(made.length === count, `expected ${count} tool call(s), got ${made.length}`);
  expect(response.finishReason === 'toolCalls', `finishReason is ${response.finishReason}, not toolCalls`);
  return made;
}

export const CASES: Case[] = [
  {
    name: 'streamed text',
    async run(session, signal) {
      let streamed = '';
      const { message, finishReason } = await session.chat({
        messages: [user('Reply with the single word: pong')], signal, onText: (delta) => { streamed += delta; },
      });
      expect(/pong/i.test(message.content), `the answer is ${JSON.stringify(message.content)}`);
      expect(streamed === message.content, 'the streamed text differs from the answer');
      expect(finishReason === 'stop', `finishReason is ${finishReason}, not stop`);
    },
  },
  {
    name: 'enum argument',
    async run(session, signal) {
      const light = tool('set_light', 'Sets the colour of the light.',
        { color: { type: 'string', enum: ['red', 'green', 'blue'] } }, ['color']);
      const [call] = calls(await session.chat({
        messages: [user('Set the light to green with the tool.')], tools: [light], signal,
      }), 1);
      expect(call?.arguments.color === 'green', `arguments are ${JSON.stringify(call?.arguments)}`);
    },
  },
  {
    name: 'parallel tool calls',
    async run(session, signal) {
      const made = calls(await session.chat({
        messages: [user('Get the weather of Rome and of Oslo. Make both tool calls at once.')],
        tools: [WEATHER], signal,
      }), 2);
      const cities = made.map((call) => String(call.arguments.city).toLowerCase()).sort().join();
      expect(cities === 'oslo,rome', `cities are ${cities}`);
      expect(made[0]?.id !== made[1]?.id, 'the two calls share an id');
    },
  },
  {
    name: 'tool result round trip',
    async run(session, signal) {
      const messages = [user('Look up the order code with the tool, then tell me the code exactly.')];
      const tools = [tool('get_order_code', 'Returns the order code.', {}, [])];
      const first = await session.chat({ messages, tools, signal });
      const [call] = calls(first, 1);
      const result: ChatMessage = { role: 'tool', toolCallId: call!.id, name: call!.name, content: 'ZX4471Q' };
      const second = await session.chat({ messages: [...messages, first.message, result], tools, signal });
      expect(second.message.content.includes('ZX4471Q'), `the answer is ${JSON.stringify(second.message.content)}`);
    },
  },
  {
    name: 'optional and nullable argument',
    async run(session, signal) {
      const book = tool('book', 'Books a table. Leave out seats unless the user gives a number.', {
        name: { type: 'string' },
        note: { type: ['string', 'null'], description: 'null when there is no note' },
        seats: { type: 'integer' },
      }, ['name', 'note']);
      const [call] = calls(await session.chat({
        messages: [user('Book a table for Ada with the tool. There is no note.')], tools: [book], signal,
      }), 1);
      const given = JSON.stringify(call?.arguments);
      expect(call?.arguments.name === 'Ada', `arguments are ${given}`);
      expect(call.arguments.note === null, `note is not null: ${given}`);
      expect(!('seats' in call.arguments), `seats was not asked for: ${given}`);
    },
  },
  {
    name: 'token limit',
    async run(session, signal) {
      const { finishReason } = await session.chat({
        messages: [user('Write a story of 500 words.')], options: { maxTokens: 16 }, signal,
      });
      expect(finishReason === 'length', `finishReason is ${finishReason}, not length`);
    },
  },
  {
    name: 'non ASCII text',
    async run(session, signal) {
      const sample = 'Perché così? مرحبا بالعالم 🚀👩‍💻';
      const { message } = await session.chat({
        messages: [user(`Repeat this line exactly, with nothing else:\n${sample}`)], signal,
      });
      expect(message.content.includes(sample), `the answer is ${JSON.stringify(message.content)}`);
    },
  },
  {
    name: 'abort mid stream',
    async run(session, signal) {
      const stop = new AbortController();
      try {
        await session.chat({
          messages: [user('Write a story of 500 words.')],
          signal: AbortSignal.any([signal, stop.signal]),
          onText: () => stop.abort(),
        });
      } catch (error) {
        if (stop.signal.aborted) return;
        throw error;
      }
      expect(false, stop.signal.aborted ? 'the aborted call returned an answer' : 'no text was streamed');
    },
  },
  // The five below show differences between providers that users of other libraries report.
  // OpenAI and Anthropic refuse the dot that MCP allows in a tool name; an adapter has to rename and map back.
  // https://github.com/BerriAI/litellm/issues/12372
  {
    name: 'dotted tool name',
    async run(session, signal) {
      const [call] = calls(await session.chat({
        messages: [user('Count the orders with the tool.')],
        tools: [tool('orders.count', 'Returns the number of orders.', {}, [])], signal,
      }), 1);
      expect(call?.name === 'orders.count', `the tool called is ${call?.name}`);
    },
  },
  // Some models refuse a request that forces a tool, where others obey it.
  // https://github.com/vercel/ai/issues/21364
  {
    name: 'forced tool choice',
    async run(session, signal) {
      const [call] = calls(await session.chat({
        messages: [user('Say hello. The city is Rome, should you need one.')],
        tools: [WEATHER], options: { toolChoice: { name: 'get_weather' } }, signal,
      }), 1);
      expect(call?.name === 'get_weather', `the tool called is ${call?.name}`);
    },
  },
  // Schemas generated from types use `$ref`, which not every API or library reads.
  // https://github.com/langchain-ai/langchainjs/issues/12266
  {
    name: 'referenced schema',
    async run(session, signal) {
      const route: ToolDefinition = {
        name: 'get_route',
        description: 'The route between two cities.',
        inputSchema: {
          type: 'object',
          properties: { from: { $ref: '#/$defs/city' }, to: { $ref: '#/$defs/city' } },
          required: ['from', 'to'],
          additionalProperties: false,
          $defs: {
            city: {
              type: 'object',
              properties: { name: { type: 'string' }, country: { type: 'string', enum: ['IT', 'NO'] } },
              required: ['name', 'country'],
              additionalProperties: false,
            },
          },
        },
      };
      const [call] = calls(await session.chat({
        messages: [user('Get the route from Rome, Italy to Oslo, Norway with the tool.')], tools: [route], signal,
      }), 1);
      const { from, to } = (call?.arguments ?? {}) as Record<string, any>;
      expect(from?.name === 'Rome' && from.country === 'IT' && to?.name === 'Oslo' && to.country === 'NO',
        `arguments are ${JSON.stringify(call?.arguments)}`);
    },
  },
  // A nested list may arrive as a string of JSON, or with its numbers as strings.
  // https://github.com/langchain-ai/langchainjs/issues/12458
  {
    name: 'nested arguments',
    async run(session, signal) {
      const item = {
        type: 'object', properties: { sku: { type: 'string' }, quantity: { type: 'integer' } },
        required: ['sku', 'quantity'], additionalProperties: false,
      };
      const [call] = calls(await session.chat({
        messages: [user('Add 2 of A1 and 5 of B7 to the cart, with one tool call.')],
        tools: [tool('add_items', 'Adds items to the cart.', { items: { type: 'array', items: item } }, ['items'])],
        signal,
      }), 1);
      const items = call?.arguments.items;
      const given = JSON.stringify(call?.arguments);
      expect(Array.isArray(items), `items is not a list: ${given}`);
      expect(JSON.stringify(items.map((one) => [one?.sku, one?.quantity])) === '[["A1",2],["B7",5]]',
        `arguments are ${given}`);
    },
  },
  // The results of parallel calls must go back together, each matched to its call, which adapters get wrong.
  // https://github.com/BerriAI/litellm/issues/17949
  {
    name: 'parallel results round trip',
    async run(session, signal) {
      const messages = [user(
        'Get the code of Rome and of Oslo with two tool calls at once, then tell me both codes exactly.',
      )];
      const tools = [tool('get_code', 'The code of a city.', { city: { type: 'string' } }, ['city'])];
      const first = await session.chat({ messages, tools, signal });
      const codes = calls(first, 2).map((call): ChatMessage => ({
        role: 'tool', toolCallId: call.id, name: call.name,
        content: String(call.arguments.city).toLowerCase() === 'rome' ? 'KT81' : 'WM36',
      }));
      const { message } = await session.chat({ messages: [...messages, first.message, ...codes], tools, signal });
      expect(message.content.includes('KT81') && message.content.includes('WM36'),
        `the answer is ${JSON.stringify(message.content)}`);
    },
  },
];
