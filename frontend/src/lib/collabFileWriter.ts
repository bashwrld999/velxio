/** The collab session's hook for programmatic content writes. */
export type CollabFileWriter = (groupId: string, fileId: string, content: string) => void;

let installed: CollabFileWriter | null = null;

export function installCollabFileWriter(writer: CollabFileWriter | null): void {
  installed = writer;
}

export function writeCollabFileContent(
  groupId: string,
  fileId: string,
  content: string,
): void {
  try {
    installed?.(groupId, fileId, content);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[collab] file writer failed:', err);
  }
}
