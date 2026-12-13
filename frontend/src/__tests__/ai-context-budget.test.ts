import { describe, expect, it } from 'vitest';
import { compactConversation } from '../ai/contextBudget';
import type { ProviderMessage } from '../ai/types';

describe('compactConversation', () => {
  it('trims old tool results and keeps the recent window intact', () => {
    const messages: ProviderMessage[] = [
      { role: 'system', content: 'system' },
      ...Array.from({ length: 30 }, (_, i) => ({
        role: 'tool' as const,
        tool_call_id: `c${i}`,
        content: `result ${i} `.repeat(200),
      })),
    ];
    const compacted = compactConversation(messages);
    expect(compacted[0]).toEqual(messages[0]);
    expect(String(compacted[1]!.content).length).toBeLessThan(500);
    expect(compacted[11]).toEqual(messages[11]);
    expect(compacted.at(-1)).toEqual(messages.at(-1));
  });
});
