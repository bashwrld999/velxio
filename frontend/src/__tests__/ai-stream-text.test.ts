import { describe, expect, it } from 'vitest';
import { closeOpenFence } from '../ai/streamText';

describe('closeOpenFence', () => {
  it('closes a backtick fence left open by a streaming answer', () => {
    const text = 'Here:\n```ts\nconst a = 1';
    expect(closeOpenFence(text)).toBe(`${text}\n\`\`\``);
  });

  it('leaves a balanced answer unchanged', () => {
    const text = '```ts\nconst a = 1\n```\nafter';
    expect(closeOpenFence(text)).toBe(text);
  });

  it('closes a tilde fence with the same marker', () => {
    const text = '~~~js\nconsole.log(1)';
    expect(closeOpenFence(text)).toBe(`${text}\n~~~`);
  });

  it('does not treat an inline triple backtick as a fence', () => {
    const text = 'use ```inline``` here';
    expect(closeOpenFence(text)).toBe(text);
  });

  it('leaves plain text alone', () => {
    expect(closeOpenFence('no code here')).toBe('no code here');
  });
});
