import { describe, expect, it } from 'vitest';
import { colorForName, normaliseDisplayName, setDisplayName } from '../collab/identity';

describe('collab identity', () => {
  it('trims, strips control chars, caps length and defaults', () => {
    expect(normaliseDisplayName('  \x00Anna  ')).toBe('Anna');
    expect(normaliseDisplayName('')).toBe('Guest');
    expect(normaliseDisplayName('x'.repeat(80))).toHaveLength(40);
  });
  it('stores a name and derives a deterministic color', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    } as unknown as Storage;
    setDisplayName('  Anna ', storage);
    expect(store.get('velxio.collab.name')).toBe('Anna');
    expect(colorForName('Anna')).toBe(colorForName('Anna'));
  });
});
