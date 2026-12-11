import type { Awareness } from 'y-protocols/awareness';

/** A turn older than this is treated as crashed and may be taken over. */
export const AI_TURN_STALE_MS = 60_000;

interface AiTurnField {
  token?: unknown;
  name?: unknown;
  startedAt?: unknown;
}

export interface RemoteAiTurn {
  clientId: number;
  name: string;
  startedAt: number;
}

/** The oldest still-valid AI turn run by another client, if any. */
export function readAiTurn(
  awareness: Awareness | null,
  now = Date.now(),
): RemoteAiTurn | null {
  if (!awareness) return null;
  for (const [clientId, state] of awareness.getStates()) {
    if (clientId === awareness.clientID) continue;
    const turn = (state as { aiTurn?: AiTurnField }).aiTurn;
    if (!turn || typeof turn.startedAt !== 'number') continue;
    if (now - turn.startedAt > AI_TURN_STALE_MS) continue;
    return {
      clientId,
      name: typeof turn.name === 'string' && turn.name ? turn.name : 'Someone',
      startedAt: turn.startedAt,
    };
  }
  return null;
}

/** Claim the project's AI turn; null means another client is already working. */
export function claimAiTurn(
  awareness: Awareness | null,
  name: string,
  now = Date.now(),
): string | null {
  if (!awareness) return '';
  if (readAiTurn(awareness, now)) return null;
  const token = `${awareness.clientID}-${now}-${Math.random().toString(36).slice(2, 8)}`;
  awareness.setLocalStateField('aiTurn', {
    token,
    name: name || 'Someone',
    startedAt: now,
  });
  return token;
}

/** Keep the lease fresh while the turn is running. */
export function heartbeatAiTurn(
  awareness: Awareness | null,
  token: string,
  now = Date.now(),
): void {
  if (!awareness || !token) return;
  const local = (awareness.getLocalState() as { aiTurn?: AiTurnField } | null)?.aiTurn;
  if (local?.token !== token) return;
  awareness.setLocalStateField('aiTurn', {
    token,
    name: typeof local.name === 'string' ? local.name : 'Someone',
    startedAt: now,
  });
}

export function releaseAiTurn(awareness: Awareness | null, token: string): void {
  if (!awareness || !token) return;
  const local = (awareness.getLocalState() as { aiTurn?: AiTurnField } | null)?.aiTurn;
  if (local?.token === token) awareness.setLocalStateField('aiTurn', null);
}
