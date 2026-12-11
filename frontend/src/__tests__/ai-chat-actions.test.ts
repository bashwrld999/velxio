import { describe, expect, it } from 'vitest';
import { canRetry, lastRetryableAssistant } from '../ai/chatActions';
import type { StoredChatMessage } from '../ai/types';

function message(
  overrides: Partial<StoredChatMessage> = {},
): StoredChatMessage {
  return {
    id: 'm',
    role: 'assistant',
    author: 'Velxio AI',
    text: 'done',
    ts: 1,
    status: 'done',
    tools: [],
    ...overrides,
  };
}

describe('canRetry', () => {
  it('refuses user messages, streaming answers, and turns that changed the project', () => {
    expect(canRetry(message({ role: 'user' }))).toBe(false);
    expect(canRetry(message({ status: 'streaming' }))).toBe(false);
    expect(canRetry(message({ mutated: true }))).toBe(false);
  });

  it('allows a plain or errored answer that did not mutate', () => {
    expect(canRetry(message())).toBe(true);
    expect(canRetry(message({ status: 'error' }))).toBe(true);
    expect(canRetry(message({ status: 'stopped', mutated: false }))).toBe(true);
  });
});

describe('lastRetryableAssistant', () => {
  it('returns the final assistant answer when it can be retried', () => {
    const answer = message({ id: 'a1' });
    expect(lastRetryableAssistant([message({ role: 'user', id: 'u1' }), answer])?.id).toBe(
      'a1',
    );
  });

  it('returns null when the last message is not a retryable answer', () => {
    const user = message({ role: 'user', id: 'u2' });
    expect(lastRetryableAssistant([message({ id: 'a1' }), user])).toBeNull();
    expect(lastRetryableAssistant([message({ id: 'a1', mutated: true })])).toBeNull();
    expect(lastRetryableAssistant([])).toBeNull();
  });
});
