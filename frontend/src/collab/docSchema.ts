import type { BoardInstance } from '../types/board';
import type { Wire } from '../types/wire';
import { serialisableBoard } from '../utils/projectPayload';

export const COLLAB_SCHEMA_VERSION = 1;

export const MAP_META = 'meta';
export const MAP_FILE_META = 'fileMeta';
export const MAP_FILE_TEXTS = 'fileTexts';
export const MAP_FOLDERS = 'folders';
export const MAP_BOARDS = 'boards';
export const MAP_BOARD_ASSETS = 'boardAssets';
export const MAP_COMPONENTS = 'components';
export const MAP_COMPONENT_PROPS = 'componentProps';
export const MAP_WIRES = 'wires';

export interface CollabComponent {
  id: string;
  metadataId: string;
  x: number;
  y: number;
  properties: Record<string, unknown>;
}

export interface CollabFileMeta {
  name: string;
  groupId: string;
  order: number;
}

/** Drop simulation-owned values; everything else is an authored setting. */
export function sanitiseComponentProperties(
  props: Record<string, unknown>,
  liveKeys: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props ?? {})) {
    if (key === 'state') continue;
    if (key === 'value' && typeof value === 'boolean') continue;
    if (liveKeys.has(key)) continue;
    out[key] = value;
  }
  return out;
}

/** Merge a remote authored property set without dropping local runtime values. */
export function mergeRemoteComponentProps(
  current: Record<string, unknown>,
  remote: Record<string, unknown>,
  liveKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(current ?? {})) {
    if (key === 'state' || (key === 'value' && typeof value === 'boolean') || liveKeys.has(key)) {
      next[key] = value;
    }
  }
  return { ...next, ...(remote ?? {}) };
}

export function serialiseBoard(b: BoardInstance): Record<string, unknown> {
  return serialisableBoard(b) as unknown as Record<string, unknown>;
}

export function serialiseBoardAssets(b: BoardInstance): Record<string, unknown> {
  return {
    boardOptions: b.boardOptions,
    spiffsFiles: b.spiffsFiles,
    sdFiles: b.sdFiles,
  };
}

export function collabComponentMeta(c: CollabComponent): Record<string, unknown> {
  return { id: c.id, metadataId: c.metadataId, x: c.x, y: c.y };
}

export function wireJson(w: Wire): string {
  return JSON.stringify(w);
}
