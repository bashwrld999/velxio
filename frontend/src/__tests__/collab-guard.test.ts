import { describe, expect, it } from 'vitest';
import { blocksSharedWorkspace } from '../lib/collabGuard';

describe('shared project guard', () => {
  it('blocks destructive workspace replacement while collab is active', () => {
    for (const action of ['new', 'import', 'example', 'restore'] as const) {
      expect(blocksSharedWorkspace(action, true)).toBe(true);
      expect(blocksSharedWorkspace(action, false)).toBe(false);
    }
  });
});
