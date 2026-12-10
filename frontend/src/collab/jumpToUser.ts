import * as Y from 'yjs';
import type { PresenceUser } from './presence';
import { useCollabStore } from '../store/useCollabStore';
import { useEditorStore } from '../store/useEditorStore';
import { useSimulatorStore } from '../store/useSimulatorStore';

/** Convert a character offset into a 1-based Monaco position. */
export function positionAtOffset(
  content: string,
  offset: number,
): { lineNumber: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, content.length));
  const before = content.slice(0, clamped);
  const lines = before.split('\n');
  return {
    lineNumber: lines.length,
    column: lines[lines.length - 1].length + 1,
  };
}

/**
 * Open the file a remote participant is viewing and reveal their cursor.
 * Returns false when the file no longer exists locally.
 */
export function jumpToUser(user: PresenceUser): boolean {
  if (!user.fileId) return false;
  const editor = useEditorStore.getState();
  let groupId: string | null = null;
  let content = '';
  for (const [candidate, files] of Object.entries(editor.fileGroups)) {
    const file = files.find((f) => f.id === user.fileId);
    if (file) {
      groupId = candidate;
      content = file.content;
      break;
    }
  }
  if (!groupId) return false;

  const board = useSimulatorStore
    .getState()
    .boards.find((b) => b.activeFileGroupId === groupId);
  if (board && board.id !== useSimulatorStore.getState().activeBoardId) {
    useSimulatorStore.getState().setActiveBoardId(board.id);
  }
  useEditorStore.getState().setActiveGroup(groupId);
  useEditorStore.getState().openFile(user.fileId);

  let offset = 0;
  const { doc, awareness } = useCollabStore.getState();
  const state = awareness?.getStates().get(user.clientId) as
    | { selection?: { anchor?: Y.RelativePosition; head?: Y.RelativePosition } }
    | undefined;
  const head = state?.selection?.head;
  if (doc && head) {
    const absolute = Y.createAbsolutePositionFromRelativePosition(head, doc);
    if (absolute && absolute.index <= content.length) offset = absolute.index;
  }

  useEditorStore.getState().setRevealLocation({
    groupId,
    fileId: user.fileId,
    position: positionAtOffset(content, offset),
  });
  return true;
}
