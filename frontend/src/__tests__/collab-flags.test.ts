import { describe, expect, it } from 'vitest';
import { collabRoutesEnabled, collabUiEnabled } from '../collab/flags';

describe('collab flags', () => {
  it('is off in pro and desktop builds', () => {
    expect(collabRoutesEnabled({ VITE_PRO_BUILD: 'true' })).toBe(false);
    expect(collabRoutesEnabled({ VITE_DESKTOP: 'true' })).toBe(false);
    expect(collabRoutesEnabled({})).toBe(true);
  });
  it('respects VITE_COLLAB for the UI only', () => {
    expect(collabUiEnabled({ VITE_COLLAB: 'false' })).toBe(false);
    expect(collabRoutesEnabled({ VITE_COLLAB: 'false' })).toBe(true);
  });
});
