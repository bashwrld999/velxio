/**
 * Minimal server-sent-events reader for OpenAI-compatible chat streams.
 *
 * A provider may split an event (or a tool-call JSON argument) across any
 * number of network chunks, so the parser buffers until it sees a blank line.
 */

import type { ProviderDelta, ToolCallDelta, Usage } from './types';

export async function* parseSse(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''))
          .join('\n');
        if (data) yield data;
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const data = buffer
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (data) yield data;
    }
  } finally {
    reader.releaseLock();
  }
}

function asToolCalls(raw: unknown): ToolCallDelta[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((entry) => {
    const value = entry as {
      index?: number;
      id?: string;
      function?: { name?: string; arguments?: string };
    };
    return {
      index: typeof value.index === 'number' ? value.index : 0,
      id: value.id,
      name: value.function?.name,
      arguments: value.function?.arguments,
    };
  });
}

function asCount(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  return 0;
}

function asUsage(raw: unknown): Usage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const prompt = asCount(value.prompt_tokens);
  const completion = asCount(value.completion_tokens);
  const total = asCount(value.total_tokens) || prompt + completion;
  const details =
    value.prompt_tokens_details && typeof value.prompt_tokens_details === 'object'
      ? (value.prompt_tokens_details as Record<string, unknown>)
      : null;
  return {
    prompt,
    completion,
    cached: asCount(details?.cached_tokens),
    total,
    estimated: false,
  };
}

export async function* parseProviderStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<ProviderDelta> {
  for await (const payload of parseSse(body)) {
    if (payload === '[DONE]') {
      yield { done: true };
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      // A malformed keep-alive should not end a turn.
      continue;
    }
    const envelope = parsed as {
      model?: unknown;
      usage?: unknown;
      choices?: Array<{
        delta?: { content?: unknown; tool_calls?: unknown };
        finish_reason?: string | null;
      }>;
    };
    const model = typeof envelope.model === 'string' ? envelope.model : undefined;
    const usage = asUsage(envelope.usage);
    const choice = envelope.choices?.[0];
    if (!choice) {
      // OpenAI sends usage on a final chunk with an empty choices array.
      if (usage || model) yield { usage, model };
      continue;
    }
    const delta = choice.delta ?? {};
    yield {
      content: typeof delta.content === 'string' ? delta.content : undefined,
      toolCalls: asToolCalls(delta.tool_calls),
      finishReason: choice.finish_reason ?? undefined,
      usage,
      model,
    };
  }
}
