import React from 'react';
import type { CollabStatus as Status } from '../../store/useCollabStore';

const LABEL: Record<Status, string> = {
  idle: 'Offline',
  connecting: 'Connecting…',
  live: 'Live',
  reconnecting: 'Reconnecting…',
  error: 'Disconnected',
};

const COLOR: Record<Status, string> = {
  idle: '#888',
  connecting: '#d6a300',
  live: '#3fb950',
  reconnecting: '#d6a300',
  error: '#f44747',
};

export const CollabStatus: React.FC<{ status: Status }> = ({ status }) => (
  <span
    style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--wb-11)' }}
    title={LABEL[status]}
  >
    <span style={{ width: 7, height: 7, borderRadius: '50%', background: COLOR[status] }} />
    {LABEL[status]}
  </span>
);
