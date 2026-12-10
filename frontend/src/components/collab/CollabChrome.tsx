import React, { useState } from 'react';
import { useCollabStore } from '../../store/useCollabStore';
import { useLocalizedNavigate } from '../../i18n/useLocalizedNavigate';
import { collabUiEnabled } from '../../collab/flags';
import { createProject, renameProject } from '../../services/collabService';
import { encodeCollaborationSeed } from '../../collab/seed';
import { buildVlxPayload } from '../../utils/vlxFile';
import { CollabHistoryModal } from './CollabHistoryModal';
import { CollabPresence } from './CollabPresence';
import { CollabStatus } from './CollabStatus';

const buttonStyle: React.CSSProperties = {
  background: 'transparent',
  border: '1px solid var(--wb-7)',
  borderRadius: 5,
  color: 'inherit',
  cursor: 'pointer',
  fontSize: 12,
  padding: '3px 8px',
};

export const CollabChrome: React.FC = () => {
  const projectId = useCollabStore((s) => s.projectId);
  const projectName = useCollabStore((s) => s.projectName);
  const status = useCollabStore((s) => s.status);
  const awareness = useCollabStore((s) => s.awareness);
  const setProjectName = useCollabStore((s) => s.setProjectName);
  const navigate = useLocalizedNavigate();
  const [busy, setBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const create = async () => {
    const name = window.prompt('Project name', 'Untitled project');
    if (name === null) return;
    setBusy(true);
    try {
      const project = await createProject(
        name,
        encodeCollaborationSeed(buildVlxPayload({ name }), name),
      );
      navigate(`/projects/${project.id}`);
    } catch {
      window.alert('Could not create the project.');
    } finally {
      setBusy(false);
    }
  };

  if (!projectId) {
    if (!collabUiEnabled(import.meta.env)) return null;
    return (
      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
        <button style={buttonStyle} disabled={busy} onClick={() => void create()}>
          Create shared project
        </button>
      </div>
    );
  }

  const rename = async () => {
    const name = window.prompt('Project name', projectName);
    if (name === null) return;
    try {
      const updated = await renameProject(projectId, name);
      setProjectName(updated.name);
    } catch {
      window.alert('Could not rename the project.');
    }
  };

  return (
    <>
      <div
        style={{
          marginLeft: 'auto',
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10,
          rowGap: 4,
          paddingLeft: 12,
          minWidth: 0,
        }}
      >
      <button
        style={{ ...buttonStyle, border: 'none', fontWeight: 600, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        title="Rename project"
        onClick={() => void rename()}
      >
        {projectName || 'Project'}
      </button>
      <CollabStatus status={status} />
      <CollabPresence awareness={awareness} />
      <button
        style={buttonStyle}
        onClick={() => {
          void navigator.clipboard?.writeText(window.location.href);
        }}
      >
        Copy link
      </button>
      <button style={buttonStyle} onClick={() => setHistoryOpen(true)}>
        History
      </button>
        <button style={buttonStyle} onClick={() => navigate('/projects')}>
          Projects
        </button>
      </div>
      {historyOpen && (
        <CollabHistoryModal
          projectId={projectId}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </>
  );
};
