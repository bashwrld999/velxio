import { create } from 'zustand';
import type * as Y from 'yjs';
import type { WebsocketProvider } from 'y-websocket';
import type { Awareness } from 'y-protocols/awareness';

export type CollabStatus = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'error';

interface CollabState {
  projectId: string | null;
  projectName: string;
  status: CollabStatus;
  error: string | null;
  schemaVersion: number;
  doc: Y.Doc | null;
  provider: WebsocketProvider | null;
  awareness: Awareness | null;
  setProject: (
    projectId: string,
    projectName: string,
    doc: Y.Doc,
    provider: WebsocketProvider,
    awareness: Awareness,
  ) => void;
  setProjectName: (name: string) => void;
  setStatus: (status: CollabStatus) => void;
  setError: (error: string | null) => void;
  setSchemaVersion: (version: number) => void;
  reset: () => void;
}

const INITIAL = {
  projectId: null,
  projectName: '',
  status: 'idle' as CollabStatus,
  error: null,
  schemaVersion: 1,
  doc: null,
  provider: null,
  awareness: null,
};

export const useCollabStore = create<CollabState>((set) => ({
  ...INITIAL,
  setProject: (projectId, projectName, doc, provider, awareness) =>
    set({ projectId, projectName, doc, provider, awareness, status: 'connecting' }),
  setProjectName: (projectName) => set({ projectName }),
  setStatus: (status) => set({ status }),
  setError: (error) => set({ error, status: error ? 'error' : 'idle' }),
  setSchemaVersion: (schemaVersion) => set({ schemaVersion }),
  reset: () => set({ ...INITIAL }),
}));
