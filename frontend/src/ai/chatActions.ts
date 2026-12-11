import type { StoredChatMessage } from './types';

/**
 * Retry re-runs the last user prompt. A turn that changed the shared project
 * must not be retried: a second "add an LED" would add a second LED for both
 * collaborators.
 */
export function canRetry(message: StoredChatMessage): boolean {
  return (
    message.role === 'assistant' &&
    message.status !== 'streaming' &&
    message.mutated !== true
  );
}

/** The final answer, when it is the message at the end of the conversation. */
export function lastRetryableAssistant(
  messages: StoredChatMessage[],
): StoredChatMessage | null {
  const last = messages[messages.length - 1];
  return last && canRetry(last) ? last : null;
}
