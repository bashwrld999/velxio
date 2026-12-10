import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { blocksSharedWorkspace } from '../lib/collabGuard';

describe('shared project guard', () => {
  it('blocks destructive workspace replacement while collab is active', () => {
    for (const action of ['new', 'import', 'example', 'restore'] as const) {
      expect(blocksSharedWorkspace(action, true)).toBe(true);
      expect(blocksSharedWorkspace(action, false)).toBe(false);
    }
  });

  it('wires the import guard into the toolbar, not just the predicate', () => {
    const src = readFileSync(resolve(__dirname, '../components/editor/EditorToolbar.tsx'), 'utf8');
    expect(src).toMatch(/blocksSharedWorkspace\('import'/);
  });
});
