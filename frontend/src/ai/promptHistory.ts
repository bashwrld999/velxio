import type { StoredChatMessage } from './types';

/** The user's prompts, oldest first, for shell-style Up/Down recall. */
export function userPrompts(messages: StoredChatMessage[]): string[] {
  return messages
    .filter((message) => message.role === 'user')
    .map((message) => message.text.trim())
    .filter(Boolean);
}

/**
 * Move through recalled prompts. `null` means the composer is not browsing
 * history; Up starts at the newest prompt, Down past the newest clears it.
 */
export function recallPrompt(
  prompts: string[],
  index: number | null,
  direction: 'up' | 'down',
): { index: number | null; text: string } {
  if (prompts.length === 0) return { index: null, text: '' };

  if (direction === 'up') {
    const next = index === null ? prompts.length - 1 : Math.max(0, index - 1);
    return { index: next, text: prompts[next] };
  }

  if (index === null) return { index: null, text: '' };
  const next = index + 1;
  if (next >= prompts.length) return { index: null, text: '' };
  return { index: next, text: prompts[next] };
}
