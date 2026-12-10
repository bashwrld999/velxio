import React, { useEffect, useState } from 'react';
import type { Awareness } from 'y-protocols/awareness';
import { jumpToUser } from '../../collab/jumpToUser';
import { presenceUsers, samePresence, type PresenceUser } from '../../collab/presence';

interface Props {
  awareness: Awareness | null;
}

export const CollabPresence: React.FC<Props> = ({ awareness }) => {
  const [users, setUsers] = useState<PresenceUser[]>([]);

  useEffect(() => {
    if (!awareness) {
      setUsers([]);
      return;
    }
    const update = () => {
      const next = presenceUsers(awareness.getStates() as never, awareness.clientID);
      setUsers((prev) => (samePresence(prev, next) ? prev : next));
    };
    update();
    awareness.on('change', update);
    return () => awareness.off('change', update);
  }, [awareness]);

  if (!users.length) {
    return <span style={{ fontSize: 12, color: 'var(--wb-11)' }}>Only you</span>;
  }

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 6,
        rowGap: 4,
        minWidth: 0,
      }}
    >
      {users.map((user) => (
        <button
          key={user.clientId}
          type="button"
          onClick={() => {
            if (user.fileId) jumpToUser(user);
          }}
          title={
            user.fileId
              ? `Open ${user.name}'s file${user.file ? ` (${user.file})` : ''}`
              : user.name
          }
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '2px 8px',
            borderRadius: 999,
            background: `${user.color}22`,
            border: `1px solid ${user.color}`,
            fontSize: 12,
            font: 'inherit',
            color: 'inherit',
            maxWidth: 260,
            cursor: user.fileId ? 'pointer' : 'default',
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: user.color,
              flexShrink: 0,
            }}
          />
          {user.name}
          {user.file && (
            <span
              style={{
                opacity: 0.75,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              · {user.file}
            </span>
          )}
          {user.typing && (
            <span style={{ opacity: 0.6, fontStyle: 'italic', flexShrink: 0 }}>
              typing…
            </span>
          )}
        </button>
      ))}
    </span>
  );
};
