import { describe, expect, it } from 'vitest';
import {
  TOOL_SUPPORT_HINT,
  canRetry,
  lastRetryableAssistant,
  lastRevertibleAssistant,
  toolSupportHint,
} from '../ai/chatActions';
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
    expect(canRetry(message({ author: 'Conversation summary' }))).toBe(false);
  });

  it('allows retry again after the turn was reverted', () => {
    expect(canRetry(message({ mutated: true, reverted: true }))).toBe(true);
  });

  it('treats an older saved answer with a mutating tool as mutated', () => {
    expect(
      canRetry(
        message({
          tools: [{ name: 'write_file', summary: 'wrote sketch.ino', ok: true }],
        }),
      ),
    ).toBe(false);
    expect(
      canRetry(
        message({
          tools: [{ name: 'add_component', summary: 'failed', ok: false }],
        }),
      ),
    ).toBe(true);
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

describe('toolSupportHint', () => {
  it('suggests a tool-capable model only when the error mentions tools', () => {
    expect(toolSupportHint('provider rejected tools')).toBe(TOOL_SUPPORT_HINT);
    expect(toolSupportHint('401 bad key')).toBeNull();
    expect(toolSupportHint(null)).toBeNull();
  });
});

describe('lastRevertibleAssistant', () => {
  it('returns the latest answer only when it still has a journal', () => {
    const journal = { files: [], circuit: [] };
    const withJournal = message({ id: 'a1', journal });
    expect(lastRevertibleAssistant([message({ role: 'user', id: 'u1' }), withJournal])?.id).toBe(
      'a1',
    );
    expect(lastRevertibleAssistant([message({ id: 'a1' })])).toBeNull();
    expect(
      lastRevertibleAssistant([message({ id: 'a1', journal, reverted: true })]),
    ).toBeNull();
  });

  it('ignores a later user turn with no answer yet', () => {
    const journal = { files: [], circuit: [] };
    expect(
      lastRevertibleAssistant([
        message({ id: 'a1', journal }),
        message({ role: 'user', id: 'u2' }),
      ])?.id,
    ).toBe('a1');
  });
});
