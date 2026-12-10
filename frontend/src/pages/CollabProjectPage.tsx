import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useLocalizedHref, useLocalizedNavigate } from '../i18n/useLocalizedNavigate';
import { getProject } from '../services/collabService';

/** Route shell; the live session is wired in the next task. */
export const CollabProjectPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const localize = useLocalizedHref();
  const navigate = useLocalizedNavigate();
  const [error, setError] = useState('');
  const [name, setName] = useState('');

  useEffect(() => {
    if (!id) return;
    getProject(id)
      .then((project) => setName(project.name))
      .catch(() => setError('Project not found or unavailable.'));
  }, [id]);

  if (error) {
    return (
      <div style={{ maxWidth: 640, margin: '80px auto', padding: 24 }}>
        <p style={{ color: '#f44747' }}>{error}</p>
        <Link to={localize('/projects')}>Back to projects</Link>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 640, margin: '80px auto', padding: 24 }}>
      <p>Joining project{name ? ` “${name}”` : ''}…</p>
      <button onClick={() => navigate('/projects')}>Back to projects</button>
    </div>
  );
};
