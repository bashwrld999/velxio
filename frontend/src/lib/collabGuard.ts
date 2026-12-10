export type SharedWorkspaceAction = 'new' | 'import' | 'example' | 'restore';

/** Destructive whole-workspace actions must not run inside a shared project. */
export function blocksSharedWorkspace(
  action: SharedWorkspaceAction,
  collabActive: boolean,
): boolean {
  return collabActive && (action === 'new' || action === 'import' || action === 'example' || action === 'restore');
}
