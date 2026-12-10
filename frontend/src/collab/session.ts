import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import type { Awareness } from 'y-protocols/awareness';
import { getApiBase } from '../lib/apiBase';
import { collabWsBase } from '../services/collabService';
import { colorForName } from './identity';

export interface CollabSession {
  projectId: string;
  doc: Y.Doc;
  provider: WebsocketProvider;
  awareness: Awareness;
}

export interface ConnectOptions {
  timeoutMs?: number;
}

/** Connect and wait for the first server sync. */
export async function connectCollabSession(
  projectId: string,
  displayName: string,
  opts: ConnectOptions = {},
): Promise<CollabSession> {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(
    collabWsBase(getApiBase(), window.location.href),
    projectId,
    doc,
  );
  const awareness = provider.awareness;
  awareness.setLocalStateField('user', {
    name: displayName,
    color: colorForName(displayName),
  });

  const timeoutMs = opts.timeoutMs ?? 10_000;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      provider.off('sync', onSync);
      provider.off('connection-error', onError);
      if (err) {
        provider.destroy();
        doc.destroy();
        reject(err);
      } else {
        resolve();
      }
    };
    const onSync = (synced: boolean) => {
      if (synced) finish();
    };
    const onError = () => {
      // The provider keeps retrying; only the timeout decides failure here.
    };
    const timer = window.setTimeout(
      () => finish(new Error('Timed out while joining the project.')),
      timeoutMs,
    );
    provider.on('sync', onSync);
    provider.on('connection-error', onError);
  });

  return { projectId, doc, provider, awareness };
}

export function destroyCollabSession(session: CollabSession): void {
  try {
    session.provider.destroy();
  } finally {
    session.doc.destroy();
  }
}
