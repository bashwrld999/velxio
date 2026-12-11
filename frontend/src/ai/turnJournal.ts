/**
 * Selective undo for one AI turn.
 *
 * The agent snapshots the stores around each mutating tool call, reduces the
 * diffs to one net change per file/component/wire, and attaches the journal to
 * the answer. Reverting restores an item only when it still holds the value the
 * turn left, so a change made by the other collaborator (or by hand) is kept
 * and reported instead of overwritten.
 */

import * as Y from 'yjs';
import type { TurnJournal } from './types';
import type { Wire } from '../types/wire';
import { MAP_FILE_META, MAP_FILE_TEXTS, sanitiseComponentProperties } from '../collab/docSchema';
import { useEditorStore } from '../store/useEditorStore';
import { livePropertyKeys, useSimulatorStore } from '../store/useSimulatorStore';

export const MAX_JOURNAL_BYTES = 512_000;
export const MAX_FILE_BEFORE_CHARS = 128_000;

export interface AuthoredComponent {
  id: string;
  metadataId: string;
  x: number;
  y: number;
  rotation?: number;
  properties: Record<string, unknown>;
}

export interface AuthoredBoard {
  id: string;
  boardKind: string;
  x: number;
  y: number;
  rotation?: number;
  name?: string;
}

export interface TurnState {
  files: Record<
    string,
    { id: string; name: string; content: string; order: number }
  >;
  components: Record<string, AuthoredComponent>;
  wires: Record<string, Wire>;
  boards: Record<string, AuthoredBoard>;
}

export interface RevertResult {
  restored: number;
  skipped: string[];
}

/** Two 32-bit hashes; enough to notice a content change without a digest call. */
export function hashText(text: string): string {
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    fnv = Math.imul(fnv ^ code, 0x01000193);
    djb = ((djb << 5) + djb) ^ code;
  }
  return `${(fnv >>> 0).toString(16)}${(djb >>> 0).toString(16)}`;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function authoredComponent(component: {
  id: string;
  metadataId: string;
  x: number;
  y: number;
  rotation?: number;
  properties?: Record<string, unknown>;
}): AuthoredComponent {
  return {
    id: component.id,
    metadataId: component.metadataId,
    x: component.x,
    y: component.y,
    rotation: component.rotation,
    properties: sanitiseComponentProperties(
      component.properties ?? {},
      livePropertyKeys(component.id),
    ),
  };
}

function authoredBoard(board: {
  id: string;
  boardKind: string;
  x: number;
  y: number;
  rotation?: number;
  name?: string;
}): AuthoredBoard {
  return {
    id: board.id,
    boardKind: board.boardKind,
    x: board.x,
    y: board.y,
    rotation: board.rotation,
    name: board.name,
  };
}

export function captureTurnState(groupId: string): TurnState {
  const editor = useEditorStore.getState();
  const files = editor.fileGroups[groupId] ?? [];
  const simulator = useSimulatorStore.getState();
  return {
    files: Object.fromEntries(
      files.map((file, order) => [
        file.id,
        { id: file.id, name: file.name, content: file.content, order },
      ]),
    ),
    components: Object.fromEntries(
      simulator.components.map((component) => [
        component.id,
        authoredComponent(component),
      ]),
    ),
    wires: Object.fromEntries(
      simulator.wires.map((wire) => [wire.id, clone(wire)]),
    ),
    boards: Object.fromEntries(
      simulator.boards.map((board) => [board.id, authoredBoard(board)]),
    ),
  };
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function diffTurnState(
  before: TurnState,
  after: TurnState,
  groupId: string,
): TurnJournal {
  const journal: TurnJournal = { files: [], circuit: [] };

  for (const id of new Set([
    ...Object.keys(before.files),
    ...Object.keys(after.files),
  ])) {
    const old = before.files[id];
    const next = after.files[id];
    if (old && next && old.content === next.content) continue;
    const action = !old ? 'add' : !next ? 'remove' : 'update';
    journal.files.push({
      action,
      id,
      name: next?.name ?? old?.name ?? id,
      groupId,
      order: next?.order ?? old?.order ?? 0,
      before: old?.content ?? null,
      afterHash: next ? hashText(next.content) : null,
      beforeOmitted:
        old !== undefined && old.content.length > MAX_FILE_BEFORE_CHARS,
    });
  }

  for (const id of new Set([
    ...Object.keys(before.components),
    ...Object.keys(after.components),
  ])) {
    const old = before.components[id];
    const next = after.components[id];
    if (old && next && same(old, next)) continue;
    journal.circuit.push({
      kind: 'component',
      action: !old ? 'add' : !next ? 'remove' : 'update',
      id,
      before: old ? clone(old) : null,
      after: next ? clone(next) : null,
    });
  }

  for (const id of new Set([
    ...Object.keys(before.wires),
    ...Object.keys(after.wires),
  ])) {
    const old = before.wires[id];
    const next = after.wires[id];
    if (old && next && same(old, next)) continue;
    journal.circuit.push({
      kind: 'wire',
      action: !old ? 'add' : !next ? 'remove' : 'update',
      id,
      before: old ? clone(old) : null,
      after: next ? clone(next) : null,
    });
  }

  for (const id of new Set([
    ...Object.keys(before.boards),
    ...Object.keys(after.boards),
  ])) {
    const old = before.boards[id];
    const next = after.boards[id];
    if (old && next) continue; // Board edits are not made by the agent.
    journal.circuit.push({
      kind: 'board',
      action: old ? 'remove' : 'add',
      id,
      before: old ? clone(old) : null,
      after: next ? clone(next) : null,
    });
  }

  return journal;
}

function mergeFile(
  journal: TurnJournal,
  next: TurnJournal['files'][number],
): void {
  const index = journal.files.findIndex((entry) => entry.id === next.id);
  if (index === -1) {
    journal.files.push(next);
    return;
  }
  const old = journal.files[index];
  if (old.action === 'remove' && next.action === 'add') {
    if (old.before !== null && next.afterHash === hashText(old.before)) {
      journal.files.splice(index, 1);
      return;
    }
    journal.files[index] = { ...next, action: 'update', before: old.before };
    return;
  }
  // The new change starts where the old one ended: keep the first `before`
  // and the latest `after`. Add-then-remove nets out.
  if (
    old.afterHash === (next.before === null ? null : hashText(next.before)) &&
    old.action !== 'remove'
  ) {
    if (old.before === null && next.afterHash === null) {
      journal.files.splice(index, 1);
      return;
    }
    journal.files[index] = {
      ...old,
      action: old.action === 'add' && next.afterHash === null ? 'remove' : old.action,
      afterHash: next.afterHash,
      name: next.name,
      order: next.order,
    };
    return;
  }
  journal.files[index] = next;
}

function mergeCircuit(
  journal: TurnJournal,
  next: TurnJournal['circuit'][number],
): void {
  const index = journal.circuit.findIndex(
    (entry) => entry.kind === next.kind && entry.id === next.id,
  );
  if (index === -1) {
    journal.circuit.push(next);
    return;
  }
  const old = journal.circuit[index];
  if (old.action === 'remove' && next.action === 'add') {
    if (same(old.before, next.after)) {
      journal.circuit.splice(index, 1);
      return;
    }
    journal.circuit[index] = { ...next, action: 'update', before: old.before };
    return;
  }
  if (same(old.after, next.before) && old.action !== 'remove') {
    if (old.before === null && next.after === null) {
      journal.circuit.splice(index, 1);
      return;
    }
    journal.circuit[index] = {
      ...old,
      action: old.action === 'add' && next.after === null ? 'remove' : old.action,
      after: next.after,
    };
    return;
  }
  journal.circuit[index] = next;
}

/** Fold a tool's diff into the turn's net changes. */
export function mergeTurnJournal(target: TurnJournal, next: TurnJournal): void {
  for (const change of next.files) mergeFile(target, change);
  for (const change of next.circuit) mergeCircuit(target, change);
}

export function hasJournalChanges(journal: TurnJournal): boolean {
  return journal.files.length > 0 || journal.circuit.length > 0;
}

/** Drop a journal that would bloat chat storage. */
export function trimTurnJournal(journal: TurnJournal): TurnJournal | null {
  const files = journal.files.map((file) =>
    file.before !== null && file.before.length > MAX_FILE_BEFORE_CHARS
      ? { ...file, before: null, beforeOmitted: true }
      : file,
  );
  const candidate = { files, circuit: journal.circuit };
  return JSON.stringify(candidate).length > MAX_JOURNAL_BYTES ? null : candidate;
}

function replaceYText(text: Y.Text, content: string): void {
  const current = text.toString();
  if (current === content) return;
  let start = 0;
  const shared = Math.min(current.length, content.length);
  while (start < shared && current[start] === content[start]) start += 1;
  let oldEnd = current.length;
  let newEnd = content.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    current[oldEnd - 1] === content[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  const remove = oldEnd - start;
  if (remove > 0) text.delete(start, remove);
  if (newEnd > start) text.insert(start, content.slice(start, newEnd));
}

function revertFile(doc: Y.Doc, change: TurnJournal['files'][number]): string | null {
  const meta = doc.getMap<string>(MAP_FILE_META);
  const texts = doc.getMap<Y.Text>(MAP_FILE_TEXTS);
  const text = texts.get(change.id);

  if (change.action === 'add') {
    if (!text) return null;
    if (hashText(text.toString()) !== change.afterHash) return `file ${change.name}`;
    texts.delete(change.id);
    meta.delete(change.id);
    return null;
  }

  if (change.action === 'remove') {
    if (text) return `file ${change.name}`;
    if (change.before === null || change.beforeOmitted) return `file ${change.name}`;
    const restored = new Y.Text();
    restored.insert(0, change.before);
    texts.set(change.id, restored);
    meta.set(
      change.id,
      JSON.stringify({
        name: change.name,
        groupId: change.groupId,
        order: change.order,
      }),
    );
    return null;
  }

  if (!text) return `file ${change.name}`;
  if (hashText(text.toString()) !== change.afterHash) return `file ${change.name}`;
  if (change.before === null || change.beforeOmitted) return `file ${change.name}`;
  replaceYText(text, change.before);
  return null;
}

export function revertTurnJournal(doc: Y.Doc, journal: TurnJournal): RevertResult {
  const skipped: string[] = [];
  let restored = 0;

  doc.transact(() => {
    for (const change of journal.files) {
      const conflict = revertFile(doc, change);
      if (conflict) skipped.push(conflict);
      else restored += 1;
    }
  });

  const store = useSimulatorStore.getState();
  for (const change of journal.circuit) {
    if (change.kind === 'component') {
      const current = store.components.find((item) => item.id === change.id);
      if (change.action === 'add') {
        if (!current) continue;
        if (!same(authoredComponent(current), change.after)) {
          skipped.push(`component ${change.id}`);
          continue;
        }
        store.removeComponent(change.id);
        restored += 1;
        continue;
      }
      if (change.action === 'remove') {
        if (current) {
          skipped.push(`component ${change.id}`);
          continue;
        }
        if (change.before) store.addComponent(change.before as never);
        restored += 1;
        continue;
      }
      if (!current) {
        skipped.push(`component ${change.id}`);
        continue;
      }
      if (!same(authoredComponent(current), change.after)) {
        skipped.push(`component ${change.id}`);
        continue;
      }
      if (change.before) store.updateComponent(change.id, change.before as never);
      restored += 1;
      continue;
    }

    if (change.kind === 'wire') {
      const current = store.wires.find((item) => item.id === change.id);
      if (change.action === 'add') {
        if (!current) continue;
        if (!same(current, change.after)) {
          skipped.push(`wire ${change.id}`);
          continue;
        }
        store.removeWire(change.id);
        restored += 1;
        continue;
      }
      if (change.action === 'remove') {
        if (current) {
          skipped.push(`wire ${change.id}`);
          continue;
        }
        if (change.before) store.addWire(change.before as Wire);
        restored += 1;
        continue;
      }
      if (!current) {
        skipped.push(`wire ${change.id}`);
        continue;
      }
      if (!same(current, change.after)) {
        skipped.push(`wire ${change.id}`);
        continue;
      }
      if (change.before) store.updateWire(change.id, change.before as never);
      restored += 1;
      continue;
    }

    // Boards are only added by the agent.
    if (change.action === 'add') {
      if (!store.boards.some((board) => board.id === change.id)) continue;
      store.removeBoard(change.id);
      restored += 1;
    }
  }

  if (journal.circuit.length > 0) store.recalculateAllWirePositions();
  return { restored, skipped };
}
