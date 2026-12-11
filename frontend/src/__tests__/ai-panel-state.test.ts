import { describe, expect, it, vi } from 'vitest';

vi.mock('../ai/agent', () => ({ runAiTurn: vi.fn() }));
vi.mock('../ai/provider', () => ({
  getAiStatus: vi.fn(async () => ({
    enabled: true,
    model: 'test/model',
    customAllowed: true,
  })),
}));

import { canSend, needsSetup } from '../components/collab/CollabAiPanel';

describe('AI panel state', () => {
  it('blocks empty sends and sends while busy', () => {
    expect(canSend('hello', false)).toBe(true);
    expect(canSend('   ', false)).toBe(false);
    expect(canSend('hello', true)).toBe(false);
  });

  it('blocks sending when the remembered model is no longer available', () => {
    expect(canSend('hello', false, false)).toBe(false);
    expect(canSend('hello', false, true)).toBe(true);
    expect(canSend('hello', true, true)).toBe(false);
  });

  it('needs setup when neither the server nor the browser has a provider', () => {
    const server = { enabled: true, model: 'm', customAllowed: true };
    const none = { enabled: false, model: null, customAllowed: true };
    expect(
      needsSetup(server, { mode: 'server', baseUrl: '', model: '', apiKey: '' }),
    ).toBe(false);
    expect(
      needsSetup(none, { mode: 'server', baseUrl: '', model: '', apiKey: '' }),
    ).toBe(true);
    expect(
      needsSetup(none, {
        mode: 'custom',
        baseUrl: 'https://x/v1',
        model: 'm',
        apiKey: '',
      }),
    ).toBe(false);
    // The model comes from the picker now; a base URL is enough to save.
    expect(
      needsSetup(none, {
        mode: 'custom',
        baseUrl: 'https://x/v1',
        model: '',
        apiKey: '',
      }),
    ).toBe(false);
    expect(
      needsSetup(none, { mode: 'custom', baseUrl: '', model: '', apiKey: '' }),
    ).toBe(true);
  });
});
