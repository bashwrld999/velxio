import { useEffect, useMemo, useState } from 'react';
import { useCollabStore } from '../store/useCollabStore';
import {
  presenceUsers,
  samePresence,
  viewersByFile,
  type PresenceUser,
} from './presence';

/** The other connected people, refreshed whenever awareness changes. */
export function usePresenceUsers(): PresenceUser[] {
  const awareness = useCollabStore((s) => s.awareness);
  const [users, setUsers] = useState<PresenceUser[]>([]);
  useEffect(() => {
    if (!awareness) {
      setUsers([]);
      return;
    }
    const update = () => {
      const next = presenceUsers(
        awareness.getStates() as never,
        awareness.clientID,
      );
      setUsers((prev) => (samePresence(prev, next) ? prev : next));
    };
    update();
    awareness.on('change', update);
    return () => awareness.off('change', update);
  }, [awareness]);
  return users;
}

/** The same people, grouped by the file each one is viewing. */
export function useViewersByFile(): Map<string, PresenceUser[]> {
  const users = usePresenceUsers();
  return useMemo(() => viewersByFile(users), [users]);
}
