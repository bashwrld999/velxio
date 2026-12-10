import * as Y from 'yjs';
import type { BoardInstance } from '../types/board';
import type { Wire } from '../types/wire';
import type { WorkspaceFile } from '../store/useEditorStore';
import { DEFAULT_INO_CONTENT } from '../store/useEditorStore';
import { generateUUID } from '../utils/uuid';
import { buildLoadPayload, type RawProject } from '../utils/projectLoad';
import type { VlxPayload } from '../utils/vlxFile';
import {
  COLLAB_SCHEMA_VERSION,
  MAP_BOARD_ASSETS,
  MAP_BOARDS,
  MAP_COMPONENT_PROPS,
  MAP_COMPONENTS,
  MAP_FILE_META,
  MAP_FILE_TEXTS,
  MAP_FOLDERS,
  MAP_META,
  MAP_WIRES,
  sanitiseComponentProperties,
  type CollabComponent,
  type CollabFileMeta,
} from './docSchema';

export { COLLAB_SCHEMA_VERSION } from './docSchema';
export type { CollabComponent } from './docSchema';
export { mergeRemoteComponentProps, sanitiseComponentProperties } from './docSchema';

export interface CollabWorkspace {
  name: string;
  schemaVersion: number;
  boards: BoardInstance[];
  fileGroups: Record<string, WorkspaceFile[]>;
  folderGroups: Record<string, string[]>;
  components: CollabComponent[];
  wires: Wire[];
  activeBoardId: string | null;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fileIdFor(groupId: string, index: number): string {
  return index === 0 ? `${groupId}-main` : generateUUID();
}

/** Map a .vlx snapshot into the shared document. */
export function seedFromVlx(doc: Y.Doc, payload: VlxPayload, name: string): void {
  doc.transact(() => {
    const meta = doc.getMap<unknown>(MAP_META);
    meta.set('name', name);
    meta.set('schemaVersion', COLLAB_SCHEMA_VERSION);

    const boards = doc.getMap<string>(MAP_BOARDS);
    const boardAssets = doc.getMap<string>(MAP_BOARD_ASSETS);
    for (const board of payload.boards) {
      const { boardOptions, spiffsFiles, ...rest } = board;
      boards.set(board.id, JSON.stringify(rest));
      boardAssets.set(
        board.id,
        JSON.stringify({ boardOptions, spiffsFiles, sdFiles: board.sdFiles }),
      );
    }

    const components = doc.getMap<string>(MAP_COMPONENTS);
    const componentProps = doc.getMap<string>(MAP_COMPONENT_PROPS);
    for (const component of payload.components) {
      components.set(
        component.id,
        JSON.stringify({
          id: component.id,
          metadataId: component.metadataId,
          x: component.x,
          y: component.y,
        }),
      );
      componentProps.set(
        component.id,
        JSON.stringify(sanitiseComponentProperties(component.properties)),
      );
    }

    const wires = doc.getMap<string>(MAP_WIRES);
    for (const wire of payload.wires) wires.set(wire.id, JSON.stringify(wire));

    const folders = doc.getMap<string>(MAP_FOLDERS);
    for (const [groupId, paths] of Object.entries(payload.folderGroups ?? {})) {
      folders.set(groupId, JSON.stringify(paths));
    }

    const fileMeta = doc.getMap<string>(MAP_FILE_META);
    const fileTexts = doc.getMap<Y.Text>(MAP_FILE_TEXTS);
    for (const [groupId, files] of Object.entries(payload.fileGroups)) {
      files.forEach((file, index) => {
        const id = fileIdFor(groupId, index);
        fileMeta.set(
          id,
          JSON.stringify({ name: file.name, groupId, order: index } satisfies CollabFileMeta),
        );
        const text = new Y.Text();
        if (file.content) text.insert(0, file.content);
        fileTexts.set(id, text);
      });
    }
  });
}

/** Ensure a file has a text entry; an existing empty text is intentional. */
export function ensureCollabFile(
  doc: Y.Doc,
  file: Pick<WorkspaceFile, 'id' | 'name' | 'content'>,
  groupId: string,
): Y.Text {
  const existing = doc.getMap<Y.Text>(MAP_FILE_TEXTS).get(file.id);
  if (existing) return existing;
  let text!: Y.Text;
  doc.transact(() => {
    const meta = doc.getMap<string>(MAP_FILE_META);
    const texts = doc.getMap<Y.Text>(MAP_FILE_TEXTS);
    text = new Y.Text();
    if (file.content) text.insert(0, file.content);
    texts.set(file.id, text);
    if (!meta.has(file.id)) {
      const groupFiles = doc.getMap<string>(MAP_FILE_META);
      let order = 0;
      for (const raw of groupFiles.values()) {
        try {
          const parsed = JSON.parse(raw) as CollabFileMeta;
          if (parsed.groupId === groupId) order = Math.max(order, parsed.order + 1);
        } catch {
          // ignore malformed metadata
        }
      }
      meta.set(file.id, JSON.stringify({ name: file.name, groupId, order }));
    }
  });
  return text;
}

/** Read the shared document into the shapes the editor stores use. */
export function readDocToWorkspace(doc: Y.Doc): CollabWorkspace {
  const meta = doc.getMap<unknown>(MAP_META);
  const boardsMap = doc.getMap<string>(MAP_BOARDS);
  const assetsMap = doc.getMap<string>(MAP_BOARD_ASSETS);
  const componentsMap = doc.getMap<string>(MAP_COMPONENTS);
  const propsMap = doc.getMap<string>(MAP_COMPONENT_PROPS);
  const wiresMap = doc.getMap<string>(MAP_WIRES);
  const foldersMap = doc.getMap<string>(MAP_FOLDERS);
  const fileMetaMap = doc.getMap<string>(MAP_FILE_META);
  const fileTextsMap = doc.getMap<Y.Text>(MAP_FILE_TEXTS);

  const boards = [...boardsMap.entries()].map(([id, raw]) => {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = {};
    }
    let assets: Record<string, unknown> = {};
    try {
      assets = JSON.parse(assetsMap.get(id) ?? '{}');
    } catch {
      assets = {};
    }
    return { ...parsed, ...assets };
  });

  const components = [...componentsMap.entries()].map(([id, raw]) => {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = {};
    }
    let properties: Record<string, unknown> = {};
    try {
      properties = JSON.parse(propsMap.get(id) ?? '{}');
    } catch {
      properties = {};
    }
    return {
      id,
      metadataId: String(parsed.metadataId ?? ''),
      x: Number(parsed.x ?? 0),
      y: Number(parsed.y ?? 0),
      properties,
    } satisfies CollabComponent;
  });

  const wires = [...wiresMap.values()].flatMap((raw) => {
    try {
      return [JSON.parse(raw) as Wire];
    } catch {
      return [];
    }
  });

  const rawProject: RawProject = {
    board_type: String((boards[0]?.boardKind as string | undefined) ?? 'arduino-uno'),
    files: [],
    file_groups: [],
    boards_json: JSON.stringify(boards),
    code: '',
    components_json: JSON.stringify(components),
    wires_json: JSON.stringify(wires),
  };
  const loaded = buildLoadPayload(rawProject);

  const fileGroups: Record<string, WorkspaceFile[]> = {};
  for (const [id, raw] of fileMetaMap.entries()) {
    let parsed: CollabFileMeta;
    try {
      parsed = JSON.parse(raw) as CollabFileMeta;
    } catch {
      continue;
    }
    const text = fileTextsMap.get(id);
    if (!text) continue;
    const list = (fileGroups[parsed.groupId] ??= []);
    list.push({
      id,
      name: parsed.name,
      content: text.toString(),
      modified: false,
    });
  }
  for (const [groupId, files] of Object.entries(fileGroups)) {
    files.sort((a, b) => {
      const orderOf = (file: WorkspaceFile) => {
        try {
          return (JSON.parse(fileMetaMap.get(file.id) ?? '{}') as CollabFileMeta).order ?? 0;
        } catch {
          return 0;
        }
      };
      return orderOf(a) - orderOf(b) || a.name.localeCompare(b.name);
    });
    if (!files.length) delete fileGroups[groupId];
  }

  const folderGroups: Record<string, string[]> = {};
  for (const [groupId, raw] of foldersMap.entries()) {
    try {
      const paths = JSON.parse(raw);
      if (Array.isArray(paths)) folderGroups[groupId] = paths.map(String);
    } catch {
      // ignore
    }
  }

  const schemaVersion =
    typeof meta.get('schemaVersion') === 'number'
      ? (meta.get('schemaVersion') as number)
      : COLLAB_SCHEMA_VERSION;
  return {
    name: String(meta.get('name') ?? 'Untitled project'),
    schemaVersion,
    boards: loaded.boards,
    fileGroups,
    folderGroups,
    components: loaded.components as unknown as CollabComponent[],
    wires: loaded.wires as unknown as Wire[],
    activeBoardId: loaded.activeBoardId,
  };
}

export function encodeCollaborationSeed(payload: VlxPayload, name: string): string {
  const doc = new Y.Doc();
  seedFromVlx(doc, payload, name);
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return bytesToBase64(update);
}

export function starterVlxPayload(): VlxPayload {
  return {
    format: 'velxio-project',
    version: 1,
    exportedAt: new Date().toISOString(),
    name: 'Untitled project',
    boards: [
      {
        id: 'arduino-uno',
        boardKind: 'arduino-uno',
        x: 50,
        y: 50,
        activeFileGroupId: 'group-arduino-uno',
        languageMode: 'arduino',
      },
    ],
    fileGroups: {
      'group-arduino-uno': [{ name: 'sketch.ino', content: DEFAULT_INO_CONTENT }],
    },
    folderGroups: {},
    components: [],
    wires: [],
    activeBoardId: 'arduino-uno',
  };
}
