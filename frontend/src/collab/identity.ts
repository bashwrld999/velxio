export const NAME_STORAGE_KEY = 'velxio.collab.name';
export const DEFAULT_DISPLAY_NAME = 'Guest';
export const MAX_DISPLAY_NAME = 40;

export function normaliseDisplayName(raw: string): string {
  const cleaned = (raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return DEFAULT_DISPLAY_NAME;
  return cleaned.slice(0, MAX_DISPLAY_NAME);
}

function storageOrNull(storage?: Storage): Storage | null {
  if (storage) return storage;
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function getDisplayName(storage?: Storage): string | null {
  const store = storageOrNull(storage);
  if (!store) return null;
  try {
    const value = store.getItem(NAME_STORAGE_KEY);
    return value ? normaliseDisplayName(value) : null;
  } catch {
    return null;
  }
}

export function setDisplayName(name: string, storage?: Storage): string {
  const normalized = normaliseDisplayName(name);
  const store = storageOrNull(storage);
  try {
    store?.setItem(NAME_STORAGE_KEY, normalized);
  } catch {
    // storage blocked: the name still works for this session
  }
  return normalized;
}

export function clearDisplayName(storage?: Storage): void {
  const store = storageOrNull(storage);
  try {
    store?.removeItem(NAME_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function colorForName(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  const hue = hash % 360;
  return `hsl(${hue} 70% 55%)`;
}
