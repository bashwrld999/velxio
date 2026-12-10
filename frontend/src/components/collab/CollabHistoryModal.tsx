import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  createSnapshot,
  listSnapshots,
  restoreSnapshot,
  type CollabSnapshotSummary,
} from '../../services/collabService';

interface Props {
  projectId: string;
  onClose: () => void;
}

function formatTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const CollabHistoryModal: React.FC<Props> = ({ projectId, onClose }) => {
  const [snapshots, setSnapshots] = useState<CollabSnapshotSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    try {
      setSnapshots(await listSnapshots(projectId));
      setMessage('');
    } catch {
      setMessage('Could not load the history.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const checkpoint = async () => {
    setBusy(true);
    try {
      await createSnapshot(projectId);
      await load();
      setMessage('Checkpoint saved.');
    } catch {
      setMessage('Could not save a checkpoint.');
    } finally {
      setBusy(false);
    }
  };

  const restore = async (snapshot: CollabSnapshotSummary) => {
    if (
      !window.confirm(
        `Restore the version from ${formatTime(snapshot.created_at)}? ` +
          'Everyone will be reloaded and edits made after it are lost.',
      )
    ) {
      return;
    }
    setBusy(true);
    setMessage('Restoring… everyone will be reloaded.');
    try {
      await restoreSnapshot(projectId, snapshot.id);
      // The server closes the socket with code 4005; the page reloads on its
      // own. If it did not, keep the message visible.
    } catch {
      setMessage('Could not restore that snapshot.');
      setBusy(false);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Project history"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 3000,
        background: 'rgba(0,0,0,.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        boxSizing: 'border-box',
      }}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        style={{
          background: 'var(--wb-3)',
          padding: 20,
          borderRadius: 10,
          width: 520,
          maxWidth: '92vw',
          maxHeight: '80vh',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <h2 style={{ margin: 0, flex: 1 }}>Project history</h2>
          <button disabled={busy} onClick={() => void checkpoint()}>
            Save checkpoint
          </button>
          <button onClick={onClose}>Close</button>
        </div>
        <p style={{ color: 'var(--wb-11)', fontSize: 13, margin: '8px 0 12px' }}>
          Automatic snapshots are kept while people are editing. Restoring
          reloads everyone in this project.
        </p>
        {message && <p style={{ fontSize: 13 }}>{message}</p>}
        <div style={{ overflowY: 'auto', display: 'grid', gap: 8 }}>
          {loading ? (
            <p>Loading…</p>
          ) : snapshots.length === 0 ? (
            <p style={{ color: 'var(--wb-11)' }}>No snapshots yet.</p>
          ) : (
            snapshots.map((snapshot) => (
              <div
                key={snapshot.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: '8px 10px',
                  border: '1px solid var(--wb-7)',
                  borderRadius: 6,
                }}
              >
                <span style={{ flex: 1 }}>
                  {formatTime(snapshot.created_at)}
                  <span style={{ color: 'var(--wb-11)', fontSize: 12 }}>
                    {' '}
                    · {formatSize(snapshot.size)}
                  </span>
                </span>
                <button disabled={busy} onClick={() => void restore(snapshot)}>
                  Restore
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};
