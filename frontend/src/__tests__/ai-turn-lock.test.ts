import { describe, expect, it } from 'vitest';
import type { Awareness } from 'y-protocols/awareness';
import {
  AI_TURN_STALE_MS,
  claimAiTurn,
  heartbeatAiTurn,
  readAiTurn,
  releaseAiTurn,
} from '../collab/aiTurnLock';

class FakeAwareness {
  clientID = 1;
  private states = new Map<number, Record<string, unknown>>();
  private local: Record<string, unknown> | null = {};

  getStates() {
    return this.states;
  }

  getLocalState() {
    return this.local;
  }

  setLocalStateField(field: string, value: unknown) {
    this.local = { ...(this.local ?? {}), [field]: value };
  }

  remote(clientId: number, state: Record<string, unknown>) {
    this.states.set(clientId, state);
  }

  asAwareness(): Awareness {
    return this as unknown as Awareness;
  }
}

describe('AI turn lock', () => {
  it('reads a live turn from another client and ignores a stale one', () => {
    const awareness = new FakeAwareness();
    awareness.remote(2, { aiTurn: { token: 't', name: 'Bob', startedAt: 1_000 } });
    expect(readAiTurn(awareness.asAwareness(), 2_000)).toEqual({
      clientId: 2,
      name: 'Bob',
      startedAt: 1_000,
    });
    expect(
      readAiTurn(awareness.asAwareness(), 1_000 + AI_TURN_STALE_MS + 1),
    ).toBeNull();
  });

  it('ignores the local client', () => {
    const awareness = new FakeAwareness();
    awareness.remote(1, { aiTurn: { token: 't', name: 'Me', startedAt: 1_000 } });
    expect(readAiTurn(awareness.asAwareness(), 2_000)).toBeNull();
  });

  it('claims only when nobody else is working', () => {
    const awareness = new FakeAwareness();
    const token = claimAiTurn(awareness.asAwareness(), 'Alice', 5_000);
    expect(token).toBeTruthy();
    expect(awareness.getLocalState()?.aiTurn).toMatchObject({
      token,
      name: 'Alice',
      startedAt: 5_000,
    });

    const busy = new FakeAwareness();
    busy.remote(2, { aiTurn: { token: 'b', name: 'Bob', startedAt: 4_000 } });
    expect(claimAiTurn(busy.asAwareness(), 'Alice', 5_000)).toBeNull();
  });

  it('heartbeats and releases only the matching token', () => {
    const awareness = new FakeAwareness();
    const token = claimAiTurn(awareness.asAwareness(), 'Alice', 5_000)!;
    heartbeatAiTurn(awareness.asAwareness(), 'other', 6_000);
    expect(awareness.getLocalState()?.aiTurn).toMatchObject({ startedAt: 5_000 });
    heartbeatAiTurn(awareness.asAwareness(), token, 6_000);
    expect(awareness.getLocalState()?.aiTurn).toMatchObject({ startedAt: 6_000 });

    releaseAiTurn(awareness.asAwareness(), 'other');
    expect(awareness.getLocalState()?.aiTurn).toBeTruthy();
    releaseAiTurn(awareness.asAwareness(), token);
    expect(awareness.getLocalState()?.aiTurn).toBeNull();
  });
});
