import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearChat,
  clearProviderKey,
  getSessionId,
  loadChat,
  loadProvider,
  recoverStreaming,
  saveChat,
  saveProvider,
  trimMessages,
} from '../ai/chatStore';

beforeEach(() => {
  for (const key of ['p1', 'p2']) clearChat(key);
});

describe('chat store', () => {
  it('round-trips messages per project', () => {
    saveChat('p1', [
      { id: '1', role: 'user', author: 'A', text: 'hi', ts: 1, status: 'done', tools: [] },
    ]);
    expect(loadChat('p1')[0].text).toBe('hi');
    expect(loadChat('p2')).toEqual([]);
  });

  it('caps history from the front', () => {
    const messages = Array.from({ length: 5 }, (_, i) => ({
      id: String(i),
      role: 'user' as const,
      author: 'A',
      text: String(i),
      ts: i,
      status: 'done' as const,
      tools: [],
    }));
    expect(trimMessages(messages, 2).map((m) => m.id)).toEqual(['3', '4']);
  });

  it('marks an interrupted stream as stopped on load', () => {
    const messages = [
      {
        id: '1',
        role: 'assistant' as const,
        author: 'Velxio AI',
        text: 'partial',
        ts: 1,
        status: 'streaming' as const,
        tools: [],
      },
    ];
    expect(recoverStreaming(messages)[0].status).toBe('stopped');
  });

  it('stores and clears the provider key', () => {
    saveProvider({ mode: 'custom', baseUrl: 'https://x/v1', model: 'm', apiKey: 'k' });
    expect(loadProvider().apiKey).toBe('k');
    clearProviderKey();
    expect(loadProvider().apiKey).toBe('');
    expect(loadProvider().mode).toBe('custom');
  });

  it('keeps a stable session id per project', () => {
    const first = getSessionId('p1');
    expect(getSessionId('p1')).toBe(first);
    expect(getSessionId('p2')).not.toBe(first);
  });
});
