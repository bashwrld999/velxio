import { PROJECT_MUTATION_TOOLS } from './mutationTools';
import type { StoredChatMessage } from './types';

/**
 * Retry re-runs the last user prompt. A turn that changed the shared project
 * must not be retried: a second "add an LED" would add a second LED for both
 * collaborators.
 */
export function canRetry(message: StoredChatMessage): boolean {
  if (message.role !== 'assistant' || message.status === 'streaming') {
    return false;
  }
  // A compaction summary is context, not a prompt to re-run.
  if (message.author === 'Conversation summary') return false;
  // A reverted turn left the project as it was before it started.
  if (message.reverted === true) return true;
  if (message.mutated === true) return false;
  // Answers saved before `mutated` existed still say what they ran.
  if (
    message.mutated === undefined &&
    message.tools.some(
      (tool) => tool.ok && PROJECT_MUTATION_TOOLS.has(tool.name),
    )
  ) {
    return false;
  }
  return true;
}

export const TOOL_SUPPORT_HINT =
  'This model may not support tools; pick a tool-capable model.';

/** The hint to show when a provider error mentions tool support. */
export function toolSupportHint(text: string | null | undefined): string | null {
  return text && /tool/i.test(text) ? TOOL_SUPPORT_HINT : null;
}

/** The final answer, when it is the message at the end of the conversation. */
export function lastRetryableAssistant(
  messages: StoredChatMessage[],
): StoredChatMessage | null {
  const last = messages[messages.length - 1];
  return last && canRetry(last) ? last : null;
}

/** The latest answer that still has an un-reverted journal. */
export function lastRevertibleAssistant(
  messages: StoredChatMessage[],
): StoredChatMessage | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'assistant') continue;
    return message.journal && !message.reverted && message.status !== 'streaming'
      ? message
      : null;
  }
  return null;
}
