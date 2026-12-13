/**
 * Keep one AI turn inside the model's context window.
 *
 * A plan-driven turn can run 80 steps; each tool result can be 16 000
 * characters. The last 20 tool results stay verbatim (the model is usually
 * working on them); older ones keep their first 200 characters and a note
 * that the rest was trimmed. User, assistant and system messages are never
 * touched — the conversation's intent must survive.
 */

import type { ProviderMessage } from './types';

const TRIM_AT = 240;
const TRIM_TO = 200;

export function compactConversation(
  messages: ProviderMessage[],
  keepToolMessages = 20,
): ProviderMessage[] {
  const keep = new Array<boolean>(messages.length).fill(true);
  let toolCount = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]!.role !== 'tool') continue;
    if (toolCount < keepToolMessages) {
      toolCount += 1;
      continue;
    }
    keep[index] = false;
  }

  return messages.map((message, index) => {
    if (keep[index] || message.role !== 'tool') return message;
    if (typeof message.content !== 'string') return message;
    if (message.content.length <= TRIM_AT) return message;
    return {
      ...message,
      content: `${message.content.slice(0, TRIM_TO)}\n… (earlier result trimmed)`,
    };
  });
}
