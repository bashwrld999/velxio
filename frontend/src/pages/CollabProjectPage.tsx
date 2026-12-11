import React, { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import * as Y from 'yjs';
import { EditorPage } from './EditorPage';
import { useCollabStore } from '../store/useCollabStore';
import { useEditorStore } from '../store/useEditorStore';
import { useSimulatorStore } from '../store/useSimulatorStore';
import { useLocalizedHref, useLocalizedNavigate } from '../i18n/useLocalizedNavigate';
import { getCollabStatus, getProject } from '../services/collabService';
import { connectCollabSession, destroyCollabSession, type CollabSession } from '../collab/session';
import {
  COLLAB_SCHEMA_VERSION,
  ensureCollabFile,
  readDocToWorkspace,
  seedFromVlx,
  starterVlxPayload,
} from '../collab/seed';
import { getDisplayName, setDisplayName } from '../collab/identity';
import { CollabNameModal } from '../components/collab/CollabNameModal';
import { CollabSyncNotice } from '../components/collab/CollabSyncNotice';
import { CollabAiPanel } from '../components/collab/CollabAiPanel';
import { installCollabFileWriter } from '../lib/collabFileWriter';
import { startFileBridge } from '../collab/fileBridge';
import { startCircuitBridge } from '../collab/circuitBridge';

function resetWorkspaceToStarter(): void {
  const doc = new Y.Doc();
  seedFromVlx(doc, starterVlxPayload(), 'Untitled project');
  const workspace = readDocToWorkspace(doc);
  doc.destroy();
  useSimulatorStore.getState().loadProjectState({
    boards: workspace.boards,
    fileGroups: {},
    folderGroups: {},
    components: workspace.components as never[],
    wires: workspace.wires,
    activeBoardId: workspace.activeBoardId,
  });
  const groupId = workspace.boards[0]?.activeFileGroupId ?? Object.keys(workspace.fileGroups)[0] ?? '';
  const firstFile = workspace.fileGroups[groupId]?.[0]?.id ?? null;
  useEditorStore.getState().hydrateCollabFiles(workspace.fileGroups, {}, groupId, firstFile);
}

export const CollabProjectPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const localize = useLocalizedHref();
  const navigate = useLocalizedNavigate();
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [identity, setIdentity] = useState<string | null>(() => getDisplayName());
  const [namePrompt, setNamePrompt] = useState(() => getDisplayName() === null);
  const projectName = useCollabStore((s) => s.projectName);
  const status = useCollabStore((s) => s.status);
  const doc = useCollabStore((s) => s.doc);
  const setProject = useCollabStore((s) => s.setProject);
  const setStatus = useCollabStore((s) => s.setStatus);
  const setProjectName = useCollabStore((s) => s.setProjectName);
  const setSchemaVersion = useCollabStore((s) => s.setSchemaVersion);
  const originalTitle = useRef<string | null>(null);

  useEffect(() => {
    originalTitle.current = document.title;
    return () => {
      if (originalTitle.current !== null) document.title = originalTitle.current;
    };
  }, []);

  useEffect(() => {
    if (!projectName) return;
    document.title = `${status === 'reconnecting' ? '● ' : ''}${projectName} — Velxio`;
  }, [projectName, status]);

  useEffect(() => {
    if (!id) return;
    if (!identity) {
      setNamePrompt(true);
      return;
    }
    let cancelled = false;
    let session: CollabSession | null = null;
    let hydrated = false;
    let restored = false;
    let stopFileBridge: (() => void) | null = null;
    let stopCircuitBridge: (() => void) | null = null;
    let stopFilePresence: (() => void) | null = null;
    let circuitRaf = 0;
    let metaObserver: (() => void) | null = null;
    let statusHandler: ((event: { status: 'connected' | 'disconnected' | 'connecting' }) => void) | null =
      null;
    let syncHandler: ((synced: boolean) => void) | null = null;
    let closeHandler: ((event: CloseEvent | null) => void) | null = null;
    let beforeUnload: ((event: BeforeUnloadEvent) => void) | null = null;

    (async () => {
      try {
        const status = await getCollabStatus();
        if (!status.enabled) {
          setError('Collaboration is disabled on this server.');
          return;
        }
        const project = await getProject(id);
        if (cancelled) return;
        setProjectName(project.name);
        const sessionResult = await connectCollabSession(id, identity);
        if (cancelled) {
          destroyCollabSession(sessionResult);
          return;
        }
        session = sessionResult;
        setProject(
          id,
          project.name,
          session.doc,
          session.provider,
          session.awareness,
        );
        setStatus('live');
        const meta = session.doc.getMap<unknown>('meta');
        metaObserver = () => {
          const name = meta.get('name');
          if (typeof name === 'string') setProjectName(name);
        };
        meta.observe(metaObserver);

        statusHandler = (event) => {
          if (event.status === 'connected') setStatus('live');
          else if (event.status === 'connecting') setStatus('reconnecting');
          else {
            setStatus('reconnecting');
            // A deleted project rejects the handshake forever; tell the user
            // instead of showing "Reconnecting…" indefinitely.
            void getProject(id).catch((error) => {
              if ((error as { response?: { status?: number } })?.response?.status === 404) {
                setError('This project was deleted.');
              }
            });
          }
        };
        syncHandler = (synced) => {
          if (!synced) setStatus('reconnecting');
        };
        closeHandler = (event) => {
          // The server restarted the document from a snapshot. Drop the local
          // doc BEFORE reloading: otherwise y-websocket's automatic reconnect
          // could re-upload the pre-restore state and undo the restore.
          if (event?.code !== 4005 || restored) return;
          restored = true;
          try {
            if (session) destroyCollabSession(session);
          } catch {
            // already disposed
          }
          session = null;
          window.location.reload();
        };
        session.provider.on('status', statusHandler);
        session.provider.on('sync', syncHandler);
        session.provider.on('connection-close', closeHandler);
        beforeUnload = (event: BeforeUnloadEvent) => {
          if (!session?.provider.wsconnected) {
            // Let the browser warn before dropping in-memory offline edits.
            event.preventDefault();
            event.returnValue = '';
          }
        };
        window.addEventListener('beforeunload', beforeUnload);

        const workspace = readDocToWorkspace(session.doc);
        if (workspace.schemaVersion > COLLAB_SCHEMA_VERSION) {
          destroyCollabSession(session);
          session = null;
          setError('This project was created by a newer Velxio.');
          return;
        }
        setSchemaVersion(workspace.schemaVersion);
        useSimulatorStore.getState().loadProjectState(
          {
            boards: workspace.boards,
            fileGroups: {},
            folderGroups: {},
            components: workspace.components as never[],
            wires: workspace.wires,
            activeBoardId: workspace.activeBoardId,
          },
          { seedFileGroups: false, seedBoardProjects: false },
        );
        const groupId =
          workspace.boards.find((b) => b.id === workspace.activeBoardId)?.activeFileGroupId ??
          Object.keys(workspace.fileGroups)[0] ??
          '';
        const firstFile = workspace.fileGroups[groupId]?.[0]?.id ?? null;
        useEditorStore
          .getState()
          .hydrateCollabFiles(workspace.fileGroups, workspace.folderGroups, groupId, firstFile);
        useCollabStore.getState().setProjectName(workspace.name);
        hydrated = true;

        // Tell the other participants which file this tab is looking at.
        // The key guard keeps typing from producing awareness traffic.
        let publishedFileKey = '';
        const publishActiveFile = () => {
          const editor = useEditorStore.getState();
          const file = editor.files.find((f) => f.id === editor.activeFileId) ?? null;
          const key = file ? `${file.id}\u0000${file.name}` : '';
          if (key === publishedFileKey) return;
          publishedFileKey = key;
          session?.awareness.setLocalStateField(
            'file',
            file ? { id: file.id, name: file.name } : null,
          );
        };
        publishActiveFile();
        const unsubscribeEditor = useEditorStore.subscribe(publishActiveFile);
        stopFilePresence = unsubscribeEditor;

        installCollabFileWriter((writerGroup, fileId, content) => {
          const file = useEditorStore.getState().fileGroups[writerGroup]?.find((f) => f.id === fileId);
          if (!file || !session) return;
          const text = ensureCollabFile(session.doc, file, writerGroup);
          if (text.toString() !== content) {
            session.doc.transact(() => {
              text.delete(0, text.length);
              text.insert(0, content);
            }, 'velxio-store');
          }
        });
        stopFileBridge = startFileBridge(session.doc);
        circuitRaf = window.requestAnimationFrame(() => {
          if (!cancelled && session) stopCircuitBridge = startCircuitBridge(session.doc);
        });

        if (!cancelled) setReady(true);
      } catch (err) {
        if (cancelled) return;
        if (session) {
          destroyCollabSession(session);
          session = null;
        }
        const message =
          (err as { response?: { status?: number } })?.response?.status === 404
            ? 'Project not found or it was deleted.'
            : (err as Error)?.message || 'Could not join the project.';
        setError(message);
      }
    })();

    return () => {
      cancelled = true;
      cancelAnimationFrame(circuitRaf);
      installCollabFileWriter(null);
      stopFilePresence?.();
      stopCircuitBridge?.();
      stopFileBridge?.();
      if (beforeUnload) window.removeEventListener('beforeunload', beforeUnload);
      if (session) {
        if (statusHandler) session.provider.off('status', statusHandler);
        if (syncHandler) session.provider.off('sync', syncHandler);
        if (closeHandler) session.provider.off('connection-close', closeHandler);
        if (metaObserver) session.doc.getMap<unknown>('meta').unobserve(metaObserver);
        destroyCollabSession(session);
      }
      useCollabStore.getState().reset();
      if (hydrated) resetWorkspaceToStarter();
    };
  }, [
    id,
    identity,
    setError,
    setProject,
    setProjectName,
    setSchemaVersion,
    setStatus,
  ]);

  if (namePrompt) {
    return (
      <>
        <CollabNameModal
          initial={identity ?? ''}
          onConfirm={(name) => {
            const normalized = setDisplayName(name);
            setIdentity(normalized);
            setNamePrompt(false);
          }}
          onCancel={() => navigate('/projects')}
        />
        <div style={{ maxWidth: 640, margin: '80px auto', padding: 24 }}>
          <p>Waiting for your name…</p>
        </div>
      </>
    );
  }

  if (error) {
    return (
      <div style={{ maxWidth: 640, margin: '80px auto', padding: 24 }}>
        <p style={{ color: '#f44747' }}>{error}</p>
        <Link to={localize('/projects')}>Back to projects</Link>
      </div>
    );
  }

  if (!ready) {
    return (
      <div style={{ maxWidth: 640, margin: '80px auto', padding: 24 }}>
        <p>Joining project…</p>
        <Link to={localize('/projects')}>Back to projects</Link>
      </div>
    );
  }

  return (
    <>
      <EditorPage />
      <CollabSyncNotice />
      {doc && id && <CollabAiPanel doc={doc} projectId={id} />}
    </>
  );
};
