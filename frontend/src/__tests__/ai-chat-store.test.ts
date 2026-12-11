import { beforeEach, describe, expect, it } from 'vitest';
import {
  addTurnUsage,
  clearChat,
  clearUsage,
  loadUsage,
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
  for (const key of ['p1', 'p2']) {
    clearChat(key);
    clearUsage(key);
  }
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

describe('usage record', () => {
  const usage = {
    prompt: 10,
    completion: 5,
    cached: 2,
    total: 15,
    estimated: false,
  };

  it('starts at zero for a new project', () => {
    expect(loadUsage('p1')).toEqual({
      prompt: 0,
      completion: 0,
      cached: 0,
      total: 0,
      estimated: false,
      turns: 0,
      lastPrompt: 0,
      lastModel: null,
      byModel: {},
    });
  });

  it('accumulates turns and per-model totals', () => {
    addTurnUsage('p1', { model: 'a', usage, promptTokens: 12 });
    const record = addTurnUsage('p1', {
      model: 'b',
      usage: { ...usage, prompt: 20, completion: 8, total: 28, cached: 0 },
      promptTokens: 22,
    });

    expect(record.prompt).toBe(30);
    expect(record.completion).toBe(13);
    expect(record.cached).toBe(2);
    expect(record.total).toBe(43);
    expect(record.turns).toBe(2);
    expect(record.lastPrompt).toBe(22);
    expect(record.lastModel).toBe('b');
    expect(record.byModel.a).toEqual({ prompt: 10, completion: 5, cached: 2 });
    expect(record.byModel.b).toEqual({ prompt: 20, completion: 8, cached: 0 });
  });

  it('clears a project record without touching another', () => {
    addTurnUsage('p1', { model: 'a', usage, promptTokens: 12 });
    addTurnUsage('p2', { model: 'a', usage, promptTokens: 12 });
    clearUsage('p1');
    expect(loadUsage('p1').turns).toBe(0);
    expect(loadUsage('p2').turns).toBe(1);
  });
});

describe('provider capability', () => {
  it('round-trips supportsTools and defaults old records to null', () => {
    saveProvider({
      mode: 'server',
      baseUrl: '',
      model: 'm',
      apiKey: '',
      supportsTools: false,
    });
    expect(loadProvider().supportsTools).toBe(false);

    saveProvider({ mode: 'server', baseUrl: '', model: '', apiKey: '' });
    expect(loadProvider().supportsTools).toBeNull();
  });

  it('keeps model, usage, mutation, and tool detail on a message', () => {
    saveChat('p1', [
      {
        id: '1',
        role: 'assistant',
        author: 'Velxio AI',
        text: 'done',
        ts: 1,
        status: 'done',
        tools: [
          { name: 'write_file', summary: 'wrote sketch.ino', ok: true, detail: 'x' },
        ],
        model: 'deepseek-v4.1-flash',
        usage: { prompt: 10, completion: 5, cached: 2, total: 15, estimated: false },
        mutated: true,
      },
    ]);
    const [message] = loadChat('p1');
    expect(message.model).toBe('deepseek-v4.1-flash');
    expect(message.usage).toEqual({
      prompt: 10,
      completion: 5,
      cached: 2,
      total: 15,
      estimated: false,
    });
    expect(message.mutated).toBe(true);
    expect(message.tools[0].detail).toBe('x');
  });
});
