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

  it('yields usage and the served model from a final chunk with no choices', async () => {
    const deltas = await collect(
      parseProviderStream(
        bodyFrom([
          'data: {"model":"m1","choices":[{"delta":{"content":"hi"}}]}\n\n',
          'data: {"model":"m1","usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"prompt_tokens_details":{"cached_tokens":2}}}\n\n',
          'data: [DONE]\n\n',
        ]),
      ),
    );
    expect(deltas[0].model).toBe('m1');
    expect(deltas[1].usage).toEqual({
      prompt: 10,
      completion: 5,
      cached: 2,
      total: 15,
      estimated: false,
    });
  });

  it('falls back to prompt plus completion when total is absent', async () => {
    const deltas = await collect(
      parseProviderStream(
        bodyFrom([
          'data: {"usage":{"prompt_tokens":4,"completion_tokens":6}}\n\n',
          'data: [DONE]\n\n',
        ]),
      ),
    );
    expect(deltas[0].usage).toMatchObject({ prompt: 4, completion: 6, total: 10 });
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
