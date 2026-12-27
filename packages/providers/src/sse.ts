// Server-sent events from a fetch body.
// https://html.spec.whatwg.org/multipage/server-sent-events.html#parsing-an-event-stream

export interface SseEvent {
  event?: string;
  data: string;
}

export async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let name: string | undefined;
  let data: string[] = [];

  function* take(lines: string[]): Generator<SseEvent> {
    for (const line of lines) {
      if (line === '') {
        if (data.length) yield { event: name, data: data.join('\n') };
        name = undefined;
        data = [];
        continue;
      }
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'data') data.push(value);
      else if (field === 'event') name = value;
    }
  }

  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      // A final CR may be the first half of a CRLF cut between two chunks.
      const held = !done && buffer.endsWith('\r') ? '\r' : '';
      const lines = buffer.slice(0, buffer.length - held.length).split(/\r\n|\r|\n/);
      buffer = lines.pop() + held;
      yield* take(lines);
      if (done) break;
    }
    // The last event may come without its trailing blank line.
    yield* take([buffer, '']);
  } finally {
    // Stops the provider's stream when the reader leaves early.
    await reader.cancel().catch(() => undefined);
  }
}
