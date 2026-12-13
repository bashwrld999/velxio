/**
 * Per-browser storage with a memory fallback.
 *
 * The AI panel's chats, provider profiles and build plans are local to this
 * browser and must survive a reload; tests run without localStorage, so the
 * same values live in a module map.
 */

const memory = new Map<string, string>();

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.localStorage;
  } catch {
    return false;
  }
}

export function storageRead(key: string): string | null {
  if (hasLocalStorage()) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      // fall through to memory
    }
  }
  return memory.get(key) ?? null;
}

export function storageWrite(key: string, value: string): void {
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

export function storageRemove(key: string): void {
  if (hasLocalStorage()) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // ignore
    }
  }
  memory.delete(key);
}

/** Clear the in-memory fallback. Tests only. */
export function resetMemoryStorage(): void {
  memory.clear();
}
