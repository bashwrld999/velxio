import React, { useEffect, useRef, useState } from 'react';
import { useCollabStore } from '../../store/useCollabStore';

const pill: React.CSSProperties = {
  position: 'fixed',
  right: 18,
  bottom: 18,
  zIndex: 3000,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '8px 12px',
  borderRadius: 8,
  background: 'rgba(24, 24, 27, 0.95)',
  color: '#f5f5f5',
  border: '1px solid rgba(255, 255, 255, 0.14)',
  boxShadow: '0 6px 24px rgba(0, 0, 0, 0.35)',
  fontSize: 12,
  pointerEvents: 'none',
};

const dot = (color: string): React.CSSProperties => ({
  width: 8,
  height: 8,
  borderRadius: '50%',
  background: color,
  flexShrink: 0,
});

/**
 * Explains a dropped shared session instead of leaving the editor looking
 * frozen. Yjs keeps local edits and replays them, so the copy says so.
 */
export const CollabSyncNotice: React.FC = () => {
  const status = useCollabStore((s) => s.status);
  const previous = useRef(status);
  const [backOnline, setBackOnline] = useState(false);

  useEffect(() => {
    const was = previous.current;
    previous.current = status;
    if (was === 'reconnecting' && status === 'live') {
      setBackOnline(true);
      const timer = window.setTimeout(() => setBackOnline(false), 2500);
      return () => window.clearTimeout(timer);
    }
    if (status === 'reconnecting') setBackOnline(false);
    return undefined;
  }, [status]);

  if (status === 'reconnecting') {
    return (
      <div style={pill} role="status">
        <span style={dot('#d6a300')} />
        Reconnecting… your edits are kept and will sync.
      </div>
    );
  }
  if (backOnline) {
    return (
      <div style={pill} role="status">
        <span style={dot('#3fb950')} />
        Back online — everything is synced.
      </div>
    );
  }
  return null;
};
