import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sseEvents } from './sse.ts';

const STREAM = ': comment\r\nevent: a\r\ndata: perché 🚀\r\ndata:second\r\n\r\n'
  + 'data: lf\n\n\n'
  + 'data: last';

test('reads the same events wherever the chunks are cut', async () => {
  const bytes = new TextEncoder().encode(STREAM);
  for (let size = 1; size <= bytes.length; size += 1) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
        controller.close();
      },
    });
    const events = [];
    for await (const event of sseEvents(body)) events.push(event);
    assert.deepEqual(events, [
      { event: 'a', data: 'perché 🚀\nsecond' },
      { event: undefined, data: 'lf' },
      { event: undefined, data: 'last' },
    ], `chunks of ${size}`);
  }
});
