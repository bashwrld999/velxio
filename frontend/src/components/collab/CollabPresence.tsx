import React, { useEffect, useState } from 'react';
import type { Awareness } from 'y-protocols/awareness';

interface Props {
  awareness: Awareness | null;
}

interface User {
  clientId: number;
  name: string;
  color: string;
  file: string | null;
}

/** Filter out our own state and the server/empty awareness entries. */
export function presenceUsers(
  states: Map<
    number,
    {
      user?: { name?: unknown; color?: unknown };
      file?: { name?: unknown } | null;
    }
  >,
  selfId: number,
): User[] {
  const next: User[] = [];
  states.forEach((state, clientId) => {
    if (clientId === selfId) return;
    const name = state.user?.name;
    if (typeof name !== 'string' || !name.trim()) return;
    const color = typeof state.user?.color === 'string' ? state.user.color : '#0071e3';
    const file =
      typeof state.file?.name === 'string' && state.file.name.trim()
        ? state.file.name
        : null;
    next.push({ clientId, name: name.trim(), color, file });
  });
  return next;
}

export const CollabPresence: React.FC<Props> = ({ awareness }) => {
  const [users, setUsers] = useState<User[]>([]);

  useEffect(() => {
    if (!awareness) {
      setUsers([]);
      return;
    }
    const update = () => {
      setUsers(presenceUsers(awareness.getStates() as never, awareness.clientID));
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
          title={user.file ? `${user.name} · ${user.file}` : user.name}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '2px 8px',
            borderRadius: 999,
            background: `${user.color}22`,
            border: `1px solid ${user.color}`,
            fontSize: 12,
            maxWidth: 240,
          }}
        >
          <span
            style={{ width: 7, height: 7, borderRadius: '50%', background: user.color, flexShrink: 0 }}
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
        </span>
      ))}
    </span>
  );
};
