import React, { useEffect, useState } from 'react';
import type { Awareness } from 'y-protocols/awareness';

interface Props {
  awareness: Awareness | null;
}

interface User {
  clientId: number;
  name: string;
  color: string;
}

export const CollabPresence: React.FC<Props> = ({ awareness }) => {
  const [users, setUsers] = useState<User[]>([]);

  useEffect(() => {
    if (!awareness) {
      setUsers([]);
      return;
    }
    const update = () => {
      const next: User[] = [];
      awareness.getStates().forEach((state, clientId) => {
        if (clientId === awareness.clientID) return;
        const name = typeof state.user?.name === 'string' ? state.user.name : 'Guest';
        const color = typeof state.user?.color === 'string' ? state.user.color : '#0071e3';
        next.push({ clientId, name, color });
      });
      setUsers(next);
    };
    update();
    awareness.on('change', update);
    return () => awareness.off('change', update);
  }, [awareness]);

  if (!users.length) {
    return <span style={{ fontSize: 12, color: 'var(--wb-11)' }}>Only you</span>;
  }

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      {users.map((user) => (
        <span
          key={user.clientId}
          title={user.name}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '2px 8px',
            borderRadius: 999,
            background: `${user.color}22`,
            border: `1px solid ${user.color}`,
            fontSize: 12,
          }}
        >
          <span
            style={{ width: 7, height: 7, borderRadius: '50%', background: user.color }}
          />
          {user.name}
        </span>
      ))}
    </span>
  );
};
