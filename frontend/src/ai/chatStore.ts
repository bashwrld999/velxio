/**
 * Per-browser storage for the AI panel.
 *
 * A conversation belongs to one person on one browser and one project; it is
 * deliberately not part of the shared Yjs document. Provider settings live
 * beside it so "bring your own AI" survives a reload.
 */

import type { ProviderSettings, StoredChatMessage } from './types';

export const CHAT_KEEP = 100;
export const PROVIDER_KEY = 'velxio.ai.provider.v1';

const memory = new Map<string, string>();

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.localStorage;
  } catch {
    return false;
  }
}

function read(key: string): string | null {
  if (hasLocalStorage()) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      // fall through to memory
    }
  }
  return memory.get(key) ?? null;
}

function write(key: string, value: string): void {
  if (hasLocalStorage()) {
    try {
      window.localStorage.setItem(key, value);
      return;
    } catch {
      // quota or private mode: keep the in-memory copy
    }
  }
  memory.set(key, value);
}

function remove(key: string): void {
  if (hasLocalStorage()) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // ignore
    }
  }
  memory.delete(key);
}

export function chatKey(projectId: string): string {
  return `velxio.ai.chat.${projectId}.v1`;
}

export function trimMessages(
  messages: StoredChatMessage[],
  keep: number = CHAT_KEEP,
): StoredChatMessage[] {
  return messages.length > keep ? messages.slice(messages.length - keep) : messages;
}

export function recoverStreaming(messages: StoredChatMessage[]): StoredChatMessage[] {
  return messages.map((message) =>
    message.status === 'streaming' ? { ...message, status: 'stopped' } : message,
  );
}

function isMessage(value: unknown): value is StoredChatMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as Partial<StoredChatMessage>;
  return (
    typeof message.id === 'string' &&
    (message.role === 'user' || message.role === 'assistant') &&
    typeof message.text === 'string'
  );
}

export function loadChat(projectId: string): StoredChatMessage[] {
  const raw = read(chatKey(projectId));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const messages = parsed.filter(isMessage).map((message) => ({
      ...message,
      author: typeof message.author === 'string' ? message.author : '',
      ts: typeof message.ts === 'number' ? message.ts : 0,
      status: message.status ?? 'done',
      tools: Array.isArray(message.tools) ? message.tools : [],
    })) as StoredChatMessage[];
    return recoverStreaming(trimMessages(messages));
  } catch {
    return [];
  }
}

export function saveChat(projectId: string, messages: StoredChatMessage[]): void {
  try {
    write(chatKey(projectId), JSON.stringify(trimMessages(messages)));
  } catch {
    // A full quota must not break the live conversation.
  }
}

export function clearChat(projectId: string): void {
  remove(chatKey(projectId));
}

/**
 * A stable id for one browser's conversation about one project. OpenCode Go
 * requires it in `x-opencode-session`; other providers ignore it.
 */
export function getSessionId(projectId: string): string {
  const key = `velxio.ai.session.${projectId}.v1`;
  const existing = read(key);
  if (existing) return existing;
  const generated =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `s_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  write(key, generated);
  return generated;
}

const DEFAULT_PROVIDER: ProviderSettings = {
  mode: 'server',
  baseUrl: '',
  model: '',
  apiKey: '',
};

export function loadProvider(): ProviderSettings {
  const raw = read(PROVIDER_KEY);
  if (!raw) return { ...DEFAULT_PROVIDER };
  try {
    const parsed = JSON.parse(raw) as Partial<ProviderSettings>;
    return {
      mode: parsed.mode === 'custom' ? 'custom' : 'server',
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
      model: typeof parsed.model === 'string' ? parsed.model : '',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
    };
  } catch {
    return { ...DEFAULT_PROVIDER };
  }
}

export function saveProvider(settings: ProviderSettings): void {
  write(PROVIDER_KEY, JSON.stringify(settings));
}

export function clearProviderKey(): void {
  saveProvider({ ...loadProvider(), apiKey: '' });
}
