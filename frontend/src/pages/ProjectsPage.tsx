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
import './ProjectsPage.css';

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
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!menuFor) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('.project-menu-wrap')) setMenuFor(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuFor(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuFor]);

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
      <div className="projects-page">
        <h1 className="projects-title">Projects</h1>
        <p className="projects-subtitle">Collaboration is disabled on this server.</p>
        <p style={{ marginTop: 18 }}>
          <Link className="btn btn-primary" to={localize('/editor')}>
            Open the editor
          </Link>
        </p>
      </div>
    );
  }

  return (
    <div className="projects-page">
      <header className="projects-header">
        <div>
          <h1 className="projects-title">Projects</h1>
          <p className="projects-subtitle">
            Shared on this server. Anyone who can open it can view, edit,
            duplicate or delete these projects.
          </p>
        </div>
        <div className="projects-header-actions">
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={() => setNewOpen(true)}
          >
            New project
          </button>
          <button
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => importRef.current?.click()}
          >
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
      </header>

      {error && <p className="projects-error">{error}</p>}

      {loading ? (
        <p className="projects-loading">Loading projects…</p>
      ) : projects.length === 0 ? (
        <div className="projects-empty">
          <h2>No shared projects yet</h2>
          <p>Create one, or import a .vlx file to get started.</p>
          <button
            className="btn btn-primary"
            onClick={() => setNewOpen(true)}
          >
            Create the first project
          </button>
        </div>
      ) : (
        <div className="projects-grid">
          {projects.map((project) => (
            <article key={project.id} className="project-card">
              <div className="project-card-head">
                <Link
                  className="project-card-title"
                  to={localize(`/projects/${project.id}`)}
                  title={project.name}
                >
                  {project.name}
                </Link>
              </div>

              <div className="project-card-meta">
                {project.online > 0 && (
                  <span className="online-pill">
                    <span className="online-dot" />
                    {project.online} online
                  </span>
                )}
                <span>Edited {relativeTime(project.last_activity)}</span>
              </div>

              <div className="project-card-actions">
                <Link
                  className="btn btn-primary"
                  to={localize(`/projects/${project.id}`)}
                >
                  Open
                </Link>
                <div className="project-menu-wrap">
                  <button
                    className="btn btn-icon"
                    aria-label={`Actions for ${project.name}`}
                    aria-haspopup="menu"
                    aria-expanded={menuFor === project.id}
                    onClick={() =>
                      setMenuFor(menuFor === project.id ? null : project.id)
                    }
                  >
                    ⋯
                  </button>
                  {menuFor === project.id && (
                    <div className="project-menu" role="menu">
                      <button
                        role="menuitem"
                        disabled={busy}
                        onClick={() => {
                          setMenuFor(null);
                          void handleDuplicate(project);
                        }}
                      >
                        Duplicate
                      </button>
                      <button
                        role="menuitem"
                        onClick={() => {
                          setMenuFor(null);
                          void handleRename(project);
                        }}
                      >
                        Rename
                      </button>
                      <button
                        role="menuitem"
                        className="is-danger"
                        onClick={() => {
                          setMenuFor(null);
                          void handleDelete(project);
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {newOpen && (
        <div
          className="projects-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="New project"
          onClick={() => setNewOpen(false)}
        >
          <form
            className="projects-modal"
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault();
              void handleCreate();
            }}
          >
            <h2>New project</h2>
            <p>Give the shared project a name. You can rename it later.</p>
            <input
              autoFocus
              value={newName}
              maxLength={80}
              onChange={(e) => setNewName(e.target.value)}
            />
            <div className="projects-modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setNewOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Create
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
