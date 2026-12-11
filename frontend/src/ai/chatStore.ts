/**
 * Per-browser storage for the AI panel.
 *
 * A conversation belongs to one person on one browser and one project; it is
 * deliberately not part of the shared Yjs document. Provider settings live
 * beside it so "bring your own AI" survives a reload.
 */

import type {
  ProviderProfile,
  ProviderProfilesState,
  ProviderSettings,
  StoredChatMessage,
  Usage,
} from './types';

export const CHAT_KEEP = 100;
export const PROVIDER_KEY = 'velxio.ai.provider.v1';
export const PROFILES_KEY = 'velxio.ai.providers.v1';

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

export interface ChatThread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: StoredChatMessage[];
  usage: UsageRecord;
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

export function profileNameFor(settings: ProviderSettings): string {
  if (settings.mode === 'server') return 'Server default';
  const base = settings.baseUrl.trim();
  if (!base) return 'My provider';
  try {
    return new URL(base).hostname.replace(/^www\./, '') || 'My provider';
  } catch {
    return 'My provider';
  }
}

function normaliseProfile(value: unknown): ProviderProfile | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<ProviderProfile>;
  if (typeof raw.id !== 'string' || !raw.id) return null;
  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'My provider',
    mode: raw.mode === 'custom' ? 'custom' : 'server',
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
    model: typeof raw.model === 'string' ? raw.model : '',
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
    supportsTools:
      typeof raw.supportsTools === 'boolean' ? raw.supportsTools : null,
  };
}

function legacyProvider(): ProviderSettings {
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

export function loadProviderProfiles(): ProviderProfilesState {
  const raw = read(PROFILES_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { profiles?: unknown; activeId?: unknown };
      const profiles = Array.isArray(parsed.profiles)
        ? parsed.profiles.map(normaliseProfile).filter((p): p is ProviderProfile => p !== null)
        : [];
      const activeId =
        typeof parsed.activeId === 'string' &&
        profiles.some((profile) => profile.id === parsed.activeId)
          ? parsed.activeId
          : profiles[0]?.id ?? null;
      return { profiles, activeId };
    } catch {
      // fall through to migration
    }
  }

  const legacy = legacyProvider();
  const profile: ProviderProfile = {
    ...legacy,
    id: 'profile-default',
    name: profileNameFor(legacy),
  };
  const state = { profiles: [profile], activeId: profile.id };
  write(PROFILES_KEY, JSON.stringify(state));
  return state;
}

export function saveProviderProfiles(state: ProviderProfilesState): void {
  write(PROFILES_KEY, JSON.stringify(state));
}

export function upsertProviderProfile(profile: ProviderProfile): void {
  const state = loadProviderProfiles();
  const index = state.profiles.findIndex((entry) => entry.id === profile.id);
  const profiles =
    index === -1
      ? [...state.profiles, profile]
      : state.profiles.map((entry) => (entry.id === profile.id ? profile : entry));
  saveProviderProfiles({ profiles, activeId: state.activeId ?? profile.id });
}

export function setActiveProviderProfile(id: string): void {
  const state = loadProviderProfiles();
  if (!state.profiles.some((profile) => profile.id === id)) return;
  saveProviderProfiles({ ...state, activeId: id });
}

export function removeProviderProfile(id: string): void {
  const state = loadProviderProfiles();
  const profiles = state.profiles.filter((profile) => profile.id !== id);
  const activeId =
    state.activeId === id ? profiles[0]?.id ?? null : state.activeId;
  saveProviderProfiles({ profiles, activeId });
}

const DEFAULT_PROVIDER: ProviderSettings = {
  mode: 'server',
  baseUrl: '',
  model: '',
  apiKey: '',
  supportsTools: null,
};

export function loadProvider(): ProviderSettings {
  const state = loadProviderProfiles();
  const active = state.profiles.find((profile) => profile.id === state.activeId);
  if (active) {
    return {
      mode: active.mode,
      baseUrl: active.baseUrl,
      model: active.model,
      apiKey: active.apiKey,
      supportsTools: active.supportsTools ?? null,
    };
  }
  return legacyProvider();
}

export function saveProvider(settings: ProviderSettings): void {
  const normalised: ProviderSettings = {
    ...settings,
    supportsTools:
      typeof settings.supportsTools === 'boolean' ? settings.supportsTools : null,
  };
  write(PROVIDER_KEY, JSON.stringify(normalised));
  const state = loadProviderProfiles();
  const active = state.profiles.find((profile) => profile.id === state.activeId);
  if (active) {
    upsertProviderProfile({ ...active, ...normalised });
  } else {
    const profile: ProviderProfile = {
      ...normalised,
      id: `profile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: profileNameFor(normalised),
    };
    upsertProviderProfile(profile);
  }
}

export function clearProviderKey(): void {
  saveProvider({ ...loadProvider(), apiKey: '' });
}

// ── Archived conversations ─────────────────────────────────────────────────

const MAX_THREADS = 20;
const MAX_THREADS_BYTES = 2_000_000;

export function threadsKey(projectId: string): string {
  return `velxio.ai.threads.${projectId}.v1`;
}

function isThread(value: unknown): value is ChatThread {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Partial<ChatThread>;
  return (
    typeof raw.id === 'string' &&
    typeof raw.title === 'string' &&
    Array.isArray(raw.messages)
  );
}

export function listChatThreads(projectId: string): ChatThread[] {
  const raw = read(threadsKey(projectId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isThread);
  } catch {
    return [];
  }
}

function saveChatThreads(projectId: string, threads: ChatThread[]): void {
  let kept = threads.slice(0, MAX_THREADS);
  while (kept.length > 1 && JSON.stringify(kept).length > MAX_THREADS_BYTES) {
    kept = kept.slice(0, -1);
  }
  write(threadsKey(projectId), JSON.stringify(kept));
}

export function threadTitle(messages: StoredChatMessage[]): string {
  const first = messages.find(
    (message) => message.role === 'user' && message.text.trim(),
  );
  const text = first?.text.trim().replace(/\s+/g, ' ') ?? '';
  return text ? (text.length > 60 ? `${text.slice(0, 57)}…` : text) : 'Unnamed chat';
}

/** Copy the active conversation into the archive, newest first. */
export function archiveChatThread(
  projectId: string,
  messages: StoredChatMessage[],
  usage: UsageRecord,
): ChatThread[] {
  const existing = listChatThreads(projectId);
  if (messages.length === 0) return existing;
  const now = Date.now();
  const thread: ChatThread = {
    id: `thread-${now}-${Math.random().toString(36).slice(2, 8)}`,
    title: threadTitle(messages),
    createdAt: now,
    updatedAt: now,
    messages,
    usage,
  };
  const next = [thread, ...existing].slice(0, MAX_THREADS);
  saveChatThreads(projectId, next);
  return next;
}

export function deleteChatThread(projectId: string, id: string): ChatThread[] {
  const next = listChatThreads(projectId).filter((thread) => thread.id !== id);
  saveChatThreads(projectId, next);
  return next;
}

/** Remove a thread from the archive and return it, for loading into the panel. */
export function takeChatThread(projectId: string, id: string): ChatThread | null {
  const threads = listChatThreads(projectId);
  const thread = threads.find((entry) => entry.id === id) ?? null;
  if (!thread) return null;
  saveChatThreads(
    projectId,
    threads.filter((entry) => entry.id !== id),
  );
  return thread;
}

export function clearChatThreads(projectId: string): void {
  remove(threadsKey(projectId));
}

export function saveUsage(projectId: string, record: UsageRecord): void {
  write(usageKey(projectId), JSON.stringify(record));
}
