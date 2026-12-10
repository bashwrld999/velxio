import * as Y from 'yjs';
import type { WorkspaceFile } from '../store/useEditorStore';
import { useEditorStore } from '../store/useEditorStore';
import {
  MAP_FILE_META,
  MAP_FILE_TEXTS,
  MAP_FOLDERS,
  type CollabFileMeta,
} from './docSchema';

export interface EditorSnapshot {
  groups: Record<string, WorkspaceFile[]>;
  folders: Record<string, string[]>;
}

export function readEditorSnapshot(): EditorSnapshot {
  const state = useEditorStore.getState();
  return {
    groups: JSON.parse(JSON.stringify(state.fileGroups)) as Record<string, WorkspaceFile[]>,
    folders: JSON.parse(JSON.stringify(state.folderGroups)) as Record<string, string[]>,
  };
}

export function readDocEditorSnapshot(doc: Y.Doc): EditorSnapshot {
  const meta = doc.getMap<string>(MAP_FILE_META);
  const texts = doc.getMap<Y.Text>(MAP_FILE_TEXTS);
  const groups: Record<string, WorkspaceFile[]> = {};
  for (const [id, raw] of meta.entries()) {
    let parsed: CollabFileMeta;
    try {
      parsed = JSON.parse(raw) as CollabFileMeta;
    } catch {
      continue;
    }
    const text = texts.get(id);
    if (!text) continue;
    (groups[parsed.groupId] ??= []).push({
      id,
      name: parsed.name,
      content: text.toString(),
      modified: false,
    });
  }
  for (const files of Object.values(groups)) files.sort((a, b) => a.name.localeCompare(b.name));
  const folders: Record<string, string[]> = {};
  for (const [gid, raw] of doc.getMap<string>(MAP_FOLDERS).entries()) {
    try {
      const paths = JSON.parse(raw);
      if (Array.isArray(paths)) folders[gid] = paths.map(String);
    } catch {
      // ignore
    }
  }
  return { groups, folders };
}

function fileMetaFor(file: WorkspaceFile, groupId: string, order: number): string {
  return JSON.stringify({ name: file.name, groupId, order } satisfies CollabFileMeta);
}

/** Push local editor state into the shared document (metadata only). */
export function syncEditorSnapshotToDoc(
  doc: Y.Doc,
  previous: EditorSnapshot,
  current: EditorSnapshot,
): void {
  const previousIds = new Set(
    Object.values(previous.groups).flatMap((files) => files.map((f) => f.id)),
  );
  doc.transact(() => {
    const meta = doc.getMap<string>(MAP_FILE_META);
    const texts = doc.getMap<Y.Text>(MAP_FILE_TEXTS);
    for (const [groupId, files] of Object.entries(current.groups)) {
      files.forEach((file, order) => {
        if (!previousIds.has(file.id)) {
          meta.set(file.id, fileMetaFor(file, groupId, order));
          if (!texts.has(file.id)) {
            const text = new Y.Text();
            if (file.content) text.insert(0, file.content);
            texts.set(file.id, text);
          }
        } else {
          const raw = meta.get(file.id);
          let parsed: Partial<CollabFileMeta> = {};
          try {
            parsed = raw ? (JSON.parse(raw) as CollabFileMeta) : {};
          } catch {
            parsed = {};
          }
          if (parsed.name !== file.name || parsed.groupId !== groupId || parsed.order !== order) {
            meta.set(file.id, fileMetaFor(file, groupId, order));
          }
        }
      });
    }
    const currentIds = new Set(
      Object.values(current.groups).flatMap((files) => files.map((f) => f.id)),
    );
    for (const id of previousIds) {
      if (!currentIds.has(id)) {
        texts.delete(id);
        meta.delete(id);
      }
    }
    const folders = doc.getMap<string>(MAP_FOLDERS);
    for (const [groupId, paths] of Object.entries(current.folders)) {
      const raw = JSON.stringify(paths);
      if (folders.get(groupId) !== raw) folders.set(groupId, raw);
    }
    for (const groupId of folders.keys()) {
      if (!(groupId in current.folders)) folders.delete(groupId);
    }
  });
}

/** Apply the document's current file state to the editor store. */
export function applyDocEditorSnapshot(doc: Y.Doc, previous: EditorSnapshot): void {
  const current = readDocEditorSnapshot(doc);
  const previousFiles = new Map<string, { file: WorkspaceFile; groupId: string }>();
  for (const [groupId, files] of Object.entries(previous.groups)) {
    for (const file of files) previousFiles.set(file.id, { file, groupId });
  }
  const currentFiles = new Map<string, { file: WorkspaceFile; groupId: string }>();
  for (const [groupId, files] of Object.entries(current.groups)) {
    for (const file of files) currentFiles.set(file.id, { file, groupId });
  }
  const store = useEditorStore.getState();
  for (const [id, entry] of currentFiles) {
    const before = previousFiles.get(id);
    if (!before) {
      store.ensureFileGroup(entry.groupId);
      store.applyRemoteFileAdd(entry.file, entry.groupId, 0);
      continue;
    }
    if (before.file.name !== entry.file.name || before.groupId !== entry.groupId) {
      store.applyRemoteFileUpdate(id, {
        name: entry.file.name,
        groupId: entry.groupId,
      });
    }
    if (before.file.content !== entry.file.content) {
      store.applyRemoteFileContent(entry.groupId, id, entry.file.content);
    }
  }
  for (const id of previousFiles.keys()) {
    if (!currentFiles.has(id)) store.applyRemoteFileRemove(id);
  }
  for (const [groupId, paths] of Object.entries(current.folders)) {
    if (JSON.stringify(previous.folders[groupId] ?? []) !== JSON.stringify(paths)) {
      store.applyRemoteFolders(groupId, paths);
    }
  }
}

/** Subscribe the editor store to a project document. */
export function startFileBridge(doc: Y.Doc): () => void {
  let previous = readEditorSnapshot();
  let timer: number | null = null;
  let applyingRemote = false;

  const push = () => {
    timer = null;
    if (applyingRemote) return;
    const current = readEditorSnapshot();
    syncEditorSnapshotToDoc(doc, previous, current);
    previous = current;
  };

  const unsubscribe = useEditorStore.subscribe(() => {
    if (applyingRemote) return;
    if (timer === null) timer = window.setTimeout(push, 250);
  });

  const onDocChange = () => {
    applyingRemote = true;
    try {
      applyDocEditorSnapshot(doc, previous);
      previous = readEditorSnapshot();
    } finally {
      applyingRemote = false;
    }
  };

  const meta = doc.getMap(MAP_FILE_META);
  const texts = doc.getMap(MAP_FILE_TEXTS);
  const folders = doc.getMap(MAP_FOLDERS);
  meta.observe(onDocChange);
  texts.observeDeep(onDocChange);
  folders.observe(onDocChange);

  return () => {
    if (timer !== null) window.clearTimeout(timer);
    unsubscribe();
    meta.unobserve(onDocChange);
    texts.unobserveDeep(onDocChange);
    folders.unobserve(onDocChange);
  };
}
