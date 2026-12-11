import { describe, expect, it } from 'vitest';
import { recallPrompt, userPrompts } from '../ai/promptHistory';
import type { StoredChatMessage } from '../ai/types';

function message(
  role: 'user' | 'assistant',
  text: string,
  id: string,
): StoredChatMessage {
  return {
    id,
    role,
    author: role === 'user' ? 'Alice' : 'Velxio AI',
    text,
    ts: 1,
    status: 'done',
    tools: [],
  };
}

describe('userPrompts', () => {
  it('keeps user prompts in order and drops empty ones', () => {
    const messages = [
      message('user', 'first', 'u1'),
      message('assistant', 'answer', 'a1'),
      message('user', 'second', 'u2'),
      message('user', '   ', 'u3'),
    ];
    expect(userPrompts(messages)).toEqual(['first', 'second']);
  });

  it('is empty when there is no history', () => {
    expect(userPrompts([])).toEqual([]);
  });
});

describe('recallPrompt', () => {
  const prompts = ['first', 'second', 'third'];

  it('starts at the newest prompt and walks backwards', () => {
    const newest = recallPrompt(prompts, null, 'up');
    expect(newest).toEqual({ index: 2, text: 'third' });
    expect(recallPrompt(prompts, newest.index, 'up')).toEqual({
      index: 1,
      text: 'second',
    });
    expect(recallPrompt(prompts, 0, 'up')).toEqual({ index: 0, text: 'first' });
  });

  it('walks forward and clears past the newest prompt', () => {
    expect(recallPrompt(prompts, 0, 'down')).toEqual({
      index: 1,
      text: 'second',
    });
    expect(recallPrompt(prompts, 2, 'down')).toEqual({ index: null, text: '' });
    expect(recallPrompt(prompts, null, 'down')).toEqual({ index: null, text: '' });
  });

  it('is safe without history', () => {
    expect(recallPrompt([], null, 'up')).toEqual({ index: null, text: '' });
    expect(recallPrompt([], null, 'down')).toEqual({ index: null, text: '' });
  });
});
