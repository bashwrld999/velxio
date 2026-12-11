import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearChat,
  clearChatThreads,
  clearUsage,
  loadChat,
  loadUsage,
  saveChat,
} from '../ai/chatStore';
import { compactChat } from '../ai/compact';
import type { StoredChatMessage } from '../ai/types';

const provider = {
  mode: 'custom' as const,
  baseUrl: 'https://x.test/v1',
  model: 'm',
  apiKey: 'k',
};

const conversation: StoredChatMessage[] = [
  { id: 'u1', role: 'user', author: 'A', text: 'Build a traffic light', ts: 1, status: 'done', tools: [] },
  { id: 'a1', role: 'assistant', author: 'Velxio AI', text: 'Three LEDs on 8-10.', ts: 2, status: 'done', tools: [] },
  { id: 'u2', role: 'user', author: 'A', text: 'Make it cycle', ts: 3, status: 'done', tools: [] },
  { id: 'a2', role: 'assistant', author: 'Velxio AI', text: 'Compiled and ran; serial shows red.', ts: 4, status: 'done', tools: [] },
];

beforeEach(() => {
  clearChat('p1');
  clearUsage('p1');
  clearChatThreads('p1');
});

describe('compactChat', () => {
  it('archives the conversation and starts a new one with the summary', async () => {
    saveChat('p1', conversation);
    const stream = async function* () {
      yield { content: 'Traffic light built; next: add a pedestrian button.' };
      yield {
        usage: { prompt: 100, completion: 20, cached: 0, total: 120, estimated: false },
      };
      yield { done: true };
    };

    const result = await compactChat({
      projectId: 'p1',
      provider,
      messages: conversation,
      stream: stream as never,
    });

    expect(result.ok).toBe(true);
    const active = loadChat('p1');
    expect(active).toHaveLength(1);
    expect(active[0].author).toBe('Conversation summary');
    expect(active[0].text).toContain('pedestrian button');
    expect(loadUsage('p1').turns).toBe(1);
  });

  it('leaves the conversation alone when the summary call fails', async () => {
    saveChat('p1', conversation);
    const stream = async function* () {
      throw new Error('429 rate limited');
    };

    const result = await compactChat({
      projectId: 'p1',
      provider,
      messages: conversation,
      stream: stream as never,
    });

    expect(result).toMatchObject({ ok: false, error: '429 rate limited' });
    expect(loadChat('p1')).toHaveLength(4);
  });

  it('refuses a conversation that is too short', async () => {
    const result = await compactChat({
      projectId: 'p1',
      provider,
      messages: conversation.slice(0, 2),
      stream: (async function* () {}) as never,
    });
    expect(result.ok).toBe(false);
  });
});
