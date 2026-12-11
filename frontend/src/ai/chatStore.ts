/**
 * Per-browser storage for the AI panel.
 *
 * A conversation belongs to one person on one browser and one project; it is
 * deliberately not part of the shared Yjs document. Provider settings live
 * beside it so "bring your own AI" survives a reload.
 */

import type { ProviderSettings, StoredChatMessage, Usage } from './types';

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

export interface UsageRecord extends Usage {
  /** Completed turns that reported or estimated tokens. */
  turns: number;
  /** Prompt + completion of the last request, for context fill. */
  lastPrompt: number;
  lastModel: string | null;
  /** Per-model totals so switching models can still price the conversation. */
  byModel: Record<string, { prompt: number; completion: number; cached: number }>;
}

export const EMPTY_USAGE: UsageRecord = {
  prompt: 0,
  completion: 0,
  cached: 0,
  total: 0,
  estimated: false,
  turns: 0,
  lastPrompt: 0,
  lastModel: null,
  byModel: {},
};

export function usageKey(projectId: string): string {
  return `velxio.ai.usage.${projectId}.v1`;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : 0;
}

function readModelTotals(
  raw: unknown,
): UsageRecord['byModel'] {
  if (!raw || typeof raw !== 'object') return {};
  const totals: UsageRecord['byModel'] = {};
  for (const [model, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const entry = value as Record<string, unknown>;
    totals[model] = {
      prompt: count(entry.prompt),
      completion: count(entry.completion),
      cached: count(entry.cached),
    };
  }
  return totals;
}

export function loadUsage(projectId: string): UsageRecord {
  const raw = read(usageKey(projectId));
  if (!raw) return { ...EMPTY_USAGE, byModel: {} };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      prompt: count(parsed.prompt),
      completion: count(parsed.completion),
      cached: count(parsed.cached),
      total: count(parsed.total),
      estimated: parsed.estimated === true,
      turns: count(parsed.turns),
      lastPrompt: count(parsed.lastPrompt),
      lastModel: typeof parsed.lastModel === 'string' ? parsed.lastModel : null,
      byModel: readModelTotals(parsed.byModel),
    };
  } catch {
    return { ...EMPTY_USAGE, byModel: {} };
  }
}

export function addTurnUsage(
  projectId: string,
  input: { model: string; usage: Usage; promptTokens: number },
): UsageRecord {
  const current = loadUsage(projectId);
  const model = input.model || 'unknown';
  const previous = current.byModel[model] ?? { prompt: 0, completion: 0, cached: 0 };
  const next: UsageRecord = {
    prompt: current.prompt + input.usage.prompt,
    completion: current.completion + input.usage.completion,
    cached: current.cached + input.usage.cached,
    total: current.total + input.usage.total,
    estimated: current.estimated || input.usage.estimated,
    turns: current.turns + 1,
    lastPrompt: Math.max(0, Math.trunc(input.promptTokens)),
    lastModel: model,
    byModel: {
      ...current.byModel,
      [model]: {
        prompt: previous.prompt + input.usage.prompt,
        completion: previous.completion + input.usage.completion,
        cached: previous.cached + input.usage.cached,
      },
    },
  };
  write(usageKey(projectId), JSON.stringify(next));
  return next;
}

export function clearUsage(projectId: string): void {
  remove(usageKey(projectId));
}

const DEFAULT_PROVIDER: ProviderSettings = {
  mode: 'server',
  baseUrl: '',
  model: '',
  apiKey: '',
  supportsTools: null,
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
      supportsTools:
        typeof parsed.supportsTools === 'boolean' ? parsed.supportsTools : null,
    };
  } catch {
    return { ...DEFAULT_PROVIDER };
  }
}

export function saveProvider(settings: ProviderSettings): void {
  write(
    PROVIDER_KEY,
    JSON.stringify({
      ...settings,
      supportsTools:
        typeof settings.supportsTools === 'boolean' ? settings.supportsTools : null,
    }),
  );
}

export function clearProviderKey(): void {
  saveProvider({ ...loadProvider(), apiKey: '' });
}
