import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useLocalizedHref, useLocalizedNavigate } from '../i18n/useLocalizedNavigate';
import { useSEO } from '../utils/useSEO';
import { parseVlxFile, VlxParseError } from '../utils/vlxFile';
import { encodeCollaborationSeed, starterVlxPayload } from '../collab/seed';
import {
  createProject,
  deleteProject,
  duplicateProject,
  getCollabStatus,
  getProjects,
  renameProject,
  type CollabProjectSummary,
} from '../services/collabService';

function relativeTime(seconds: number): string {
  const delta = Math.max(0, Date.now() / 1000 - seconds);
  if (delta < 60) return 'just now';
  if (delta < 3600) return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h ago`;
  return `${Math.floor(delta / 86400)}d ago`;
}

export const ProjectsPage: React.FC = () => {
  const { t } = useTranslation();
  const localize = useLocalizedHref();
  const navigate = useLocalizedNavigate();
  useSEO({
    title: 'Shared Projects — Velxio',
    description: 'Shared Velxio projects on this server.',
    url: 'https://velxio.dev/projects',
    noindex: true,
  });

  const [projects, setProjects] = useState<CollabProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [disabled, setDisabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState('Untitled project');
  const importRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const [status, list] = await Promise.all([getCollabStatus(), getProjects()]);
      setDisabled(!status.enabled);
      setProjects(list);
      setError('');
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 503) setDisabled(true);
      else setError(t('collab.list.loadFailed', 'Could not load projects.'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refresh();
    // Keep the shared catalog fresh for the other participant's changes,
    // but stay quiet while the tab is hidden.
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 4000);
    const onFocus = () => void refresh();
    const onVisibility = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refresh]);

  const checkSize = async (initialState: string): Promise<boolean> => {
    try {
      const status = await getCollabStatus();
      // base64 expands by 4/3; compare the decoded estimate to the server cap.
      const decoded = Math.floor((initialState.length * 3) / 4);
      if (decoded > status.max_initial_state_bytes) {
        setError(t('collab.list.tooLarge', 'This project is too large for this server.'));
        return false;
      }
      return true;
    } catch {
      return true;
    }
  };

  const handleCreate = async () => {
    setBusy(true);
    try {
      const name = newName.trim() || 'Untitled project';
      const seed = encodeCollaborationSeed(starterVlxPayload(), name);
      if (!(await checkSize(seed))) return;
      const project = await createProject(name, seed);
      navigate(`/projects/${project.id}`);
    } catch {
      setError(t('collab.list.createFailed', 'Could not create the project.'));
    } finally {
      setBusy(false);
      setNewOpen(false);
    }
  };

  const handleImport = async (file: File) => {
    setBusy(true);
    try {
      const payload = await parseVlxFile(file);
      const name = payload.name?.trim() || file.name.replace(/\.vlx$/i, '') || 'Imported project';
      const seed = encodeCollaborationSeed(payload, name);
      if (!(await checkSize(seed))) return;
      const project = await createProject(name, seed);
      navigate(`/projects/${project.id}`);
    } catch (err) {
      setError(
        err instanceof VlxParseError
          ? err.message
          : t('collab.list.importFailed', 'Could not import that file.'),
      );
    } finally {
      setBusy(false);
      if (importRef.current) importRef.current.value = '';
    }
  };

  const handleRename = async (project: CollabProjectSummary) => {
    const name = window.prompt(t('collab.list.renamePrompt', 'Project name'), project.name);
    if (name === null) return;
    try {
      await renameProject(project.id, name);
      await refresh();
    } catch {
      setError(t('collab.list.renameFailed', 'Could not rename the project.'));
    }
  };

  const handleDuplicate = async (project: CollabProjectSummary) => {
    setBusy(true);
    try {
      await duplicateProject(project.id);
      await refresh();
    } catch {
      setError('Could not duplicate the project.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (project: CollabProjectSummary) => {
    if (!window.confirm(t('collab.list.deleteConfirm', 'Delete this project for everyone?'))) return;
    try {
      await deleteProject(project.id);
      await refresh();
    } catch {
      setError(t('collab.list.deleteFailed', 'Could not delete the project.'));
    }
  };

  if (disabled) {
    return (
      <div style={{ maxWidth: 720, margin: '80px auto', padding: 24 }}>
        <h1>Projects</h1>
        <p>Collaboration is disabled on this server.</p>
        <Link to={localize('/editor')}>Open the editor</Link>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 980, margin: '40px auto', padding: '0 24px 64px' }}>
      <div style={{ display: 'flex', alignItems: 'end', justifyContent: 'space-between', gap: 16 }}>
        <div>
          <h1 style={{ margin: 0 }}>Projects</h1>
          <p style={{ color: 'var(--wb-11)', margin: '8px 0 0' }}>
            Anyone who can open this server can view, edit and delete these projects.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
          <button disabled={busy} onClick={() => setNewOpen(true)}>
            New project
          </button>
          <button disabled={busy} onClick={() => importRef.current?.click()}>
            Import .vlx
          </button>
          <input
            ref={importRef}
            type="file"
            accept=".vlx,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImport(file);
            }}
          />
        </div>
      </div>

      {error && <p style={{ color: '#f44747', marginTop: 16 }}>{error}</p>}
      {loading ? (
        <p style={{ marginTop: 32 }}>Loading projects…</p>
      ) : projects.length === 0 ? (
        <div style={{ marginTop: 48, textAlign: 'center', color: 'var(--wb-11)' }}>
          <p>No projects yet.</p>
          <button onClick={() => setNewOpen(true)}>Create the first one</button>
        </div>
      ) : (
        <div style={{ marginTop: 28, display: 'grid', gap: 10 }}>
          {projects.map((project) => (
            <div
              key={project.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 16,
                padding: '14px 16px',
                border: '1px solid var(--wb-7)',
                borderRadius: 8,
                background: 'var(--wb-3)',
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <Link
                  to={localize(`/projects/${project.id}`)}
                  style={{ fontWeight: 600, color: 'inherit', textDecoration: 'none' }}
                >
                  {project.name}
                </Link>
                <div style={{ fontSize: 12, color: 'var(--wb-11)', marginTop: 4 }}>
                  {project.online > 0 ? `${project.online} online · ` : ''}
                  edited {relativeTime(project.last_activity)}
                </div>
              </div>
              <button
                disabled={busy}
                onClick={() => void handleDuplicate(project)}
              >
                Duplicate
              </button>
              <button onClick={() => void handleRename(project)}>Rename</button>
              <button onClick={() => void handleDelete(project)}>Delete</button>
              <Link to={localize(`/projects/${project.id}`)}>Open</Link>
            </div>
          ))}
        </div>
      )}

      {newOpen && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 2000,
          }}
        >
          <div style={{ background: 'var(--wb-3)', padding: 24, borderRadius: 10, width: 360 }}>
            <h2 style={{ marginTop: 0 }}>New project</h2>
            <input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              style={{ width: '100%', boxSizing: 'border-box', padding: 8 }}
            />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 18 }}>
              <button onClick={() => setNewOpen(false)}>Cancel</button>
              <button disabled={busy} onClick={() => void handleCreate()}>
                Create
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
