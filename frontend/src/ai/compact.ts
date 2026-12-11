/**
 * Summarise the active conversation into a fresh one.
 *
 * The old thread is archived, so nothing is lost. The new thread starts with
 * one assistant message holding the summary; the next turn sends it as
 * context, which is how a long build continues without hitting the window.
 */

import {
  addTurnUsage,
  archiveChatThread,
  clearChat,
  clearUsage,
  getSessionId,
  loadUsage,
  saveChat,
} from './chatStore';
import { buildProviderMessages } from './prompt';
import { streamCompletion } from './provider';
import type { ProviderMessage, ProviderSettings, StoredChatMessage, Usage } from './types';

export interface CompactOptions {
  projectId: string;
  provider: ProviderSettings;
  messages: StoredChatMessage[];
  signal?: AbortSignal;
  stream?: typeof streamCompletion;
}

export type CompactResult =
  | { ok: true; messages: StoredChatMessage[] }
  | { ok: false; error: string };

const SUMMARY_PROMPT =
  'Summarize this conversation for another AI that will continue the work. Keep the current state of the project, decisions already made, and open tasks. Do not add pleasantries. Use at most 300 words.';

export async function compactChat(
  options: CompactOptions,
): Promise<CompactResult> {
  if (options.messages.filter((message) => message.text.trim()).length < 4) {
    return { ok: false, error: 'There is not enough conversation to compact yet.' };
  }
  if (options.signal?.aborted) return { ok: false, error: 'Compaction was stopped.' };

  const stream = options.stream ?? streamCompletion;
  const providerOverride =
    options.provider.mode === 'custom'
      ? {
          base_url: options.provider.baseUrl,
          model: options.provider.model,
          api_key: options.provider.apiKey,
        }
      : undefined;
  const request: ProviderMessage[] = [
    { role: 'system', content: SUMMARY_PROMPT },
    ...buildProviderMessages(options.messages),
  ];

  let text = '';
  let usage: Usage | null = null;
  try {
    for await (const delta of stream(
      {
        messages: request,
        session_id: getSessionId(options.projectId),
        temperature: 0.2,
        model: options.provider.model || undefined,
        provider: providerOverride,
      },
      options.signal,
    )) {
      if (delta.content) text += delta.content;
      if (delta.usage) usage = delta.usage;
      if (delta.done) break;
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const summary = text.trim();
  if (!summary) return { ok: false, error: 'The AI returned an empty summary.' };

  archiveChatThread(options.projectId, options.messages, loadUsage(options.projectId));
  clearChat(options.projectId);
  clearUsage(options.projectId);

  const message: StoredChatMessage = {
    id: `summary_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    role: 'assistant',
    author: 'Conversation summary',
    text: `Previous conversation summary:\n\n${summary}`,
    ts: Date.now(),
    status: 'done',
    tools: [],
    model: options.provider.model || undefined,
  };
  saveChat(options.projectId, [message]);
  if (usage && usage.total > 0) {
    addTurnUsage(options.projectId, {
      model: options.provider.model || 'server-default',
      usage,
      promptTokens: usage.prompt + usage.completion,
    });
  }
  return { ok: true, messages: [message] };
}
