import { describe, expect, it } from 'vitest';
import { parseProviderStream, parseSse } from '../ai/sse';

function bodyFrom(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect<T>(it: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const value of it) out.push(value);
  return out;
}

describe('parseSse', () => {
  it('yields data payloads split across chunks', async () => {
    const payloads = await collect(
      parseSse(bodyFrom(['data: {"a"', ':1}\n\n', 'data: [DONE]\n\n'])),
    );
    expect(payloads).toEqual(['{"a":1}', '[DONE]']);
  });

  it('ignores comments and handles CRLF', async () => {
    const payloads = await collect(
      parseSse(bodyFrom([': keep-alive\r\n\r\ndata: x\r\n\r\n'])),
    );
    expect(payloads).toEqual(['x']);
  });
});

describe('parseProviderStream', () => {
  it('extracts content deltas', async () => {
    const deltas = await collect(
      parseProviderStream(
        bodyFrom([
          'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      ),
    );
    expect(deltas.map((d) => d.content).filter(Boolean)).toEqual(['Hel', 'lo']);
    expect(deltas.at(-1)?.done).toBe(true);
  });

  it('accumulates tool calls split across chunks', async () => {
    const deltas = await collect(
      parseProviderStream(
        bodyFrom([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_file","arguments":"{\\"pa"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"sketch.ino\\"}"}}]}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      ),
    );
    const calls = deltas.flatMap((d) => d.toolCalls ?? []);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ index: 0, id: 'call_1', name: 'read_file' });
    expect((calls[0].arguments ?? '') + (calls[1].arguments ?? '')).toBe(
      '{"path":"sketch.ino"}',
    );
  });
});
