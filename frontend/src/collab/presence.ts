/** Awareness-derived presence, kept out of the components so it can be tested. */

export interface AwarenessState {
  user?: { name?: unknown; color?: unknown };
  file?: { id?: unknown; name?: unknown } | null;
  typing?: unknown;
}

export interface PresenceUser {
  clientId: number;
  name: string;
  color: string;
  /** Stable file id of the file this person is viewing, when known. */
  fileId: string | null;
  /** Display name of that file. */
  file: string | null;
  typing: boolean;
}

/** Filter out our own state and the server/empty awareness entries. */
export function presenceUsers(
  states: Map<number, AwarenessState>,
  selfId: number,
): PresenceUser[] {
  const next: PresenceUser[] = [];
  states.forEach((state, clientId) => {
    if (clientId === selfId) return;
    const name = state.user?.name;
    if (typeof name !== 'string' || !name.trim()) return;
    const color = typeof state.user?.color === 'string' ? state.user.color : '#0071e3';
    const fileId =
      typeof state.file?.id === 'string' && state.file.id ? state.file.id : null;
    const file =
      typeof state.file?.name === 'string' && state.file.name.trim()
        ? state.file.name
        : null;
    next.push({
      clientId,
      name: name.trim(),
      color,
      fileId,
      file,
      typing: state.typing === true,
    });
  });
  return next;
}

/** Cheap equality so cursor-only awareness updates do not re-render the tree. */
export function samePresence(a: PresenceUser[], b: PresenceUser[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.clientId !== y.clientId ||
      x.name !== y.name ||
      x.color !== y.color ||
      x.fileId !== y.fileId ||
      x.file !== y.file ||
      x.typing !== y.typing
    ) {
      return false;
    }
  }
  return true;
}

/** Group connected people by the file they are viewing. */
export function viewersByFile(users: PresenceUser[]): Map<string, PresenceUser[]> {
  const byFile = new Map<string, PresenceUser[]>();
  for (const user of users) {
    if (!user.fileId) continue;
    const viewers = byFile.get(user.fileId);
    if (viewers) viewers.push(user);
    else byFile.set(user.fileId, [user]);
  }
  return byFile;
}
