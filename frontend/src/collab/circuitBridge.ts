import * as Y from 'yjs';
import type { BoardInstance, BoardKind } from '../types/board';
import type { Wire } from '../types/wire';
import {
  livePropertyKeys,
  useSimulatorStore,
} from '../store/useSimulatorStore';
import {
  MAP_BOARD_ASSETS,
  MAP_BOARDS,
  MAP_COMPONENT_PROPS,
  MAP_COMPONENTS,
  MAP_WIRES,
  collabComponentMeta,
  sanitiseComponentProperties,
  serialiseBoard,
  serialiseBoardAssets,
  type CollabComponent,
} from './docSchema';

export interface CircuitSnapshot {
  boards: BoardInstance[];
  components: CollabComponent[];
  wires: Wire[];
}

export function readCircuitSnapshot(): CircuitSnapshot {
  const state = useSimulatorStore.getState();
  return {
    boards: state.boards.map((b) => ({ ...b })),
    components: state.components.map((c) => ({
      id: c.id,
      metadataId: c.metadataId,
      x: c.x,
      y: c.y,
      properties: { ...c.properties },
    })),
    wires: state.wires.map((w) => ({ ...w })),
  };
}

function parseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Push local board/component/wire changes into the shared document. */
export function syncCircuitSnapshotToDoc(
  doc: Y.Doc,
  previous: CircuitSnapshot,
  current: CircuitSnapshot,
): void {
  const previousBoards = new Map(previous.boards.map((b) => [b.id, b]));
  const previousComponents = new Map(previous.components.map((c) => [c.id, c]));
  const previousWires = new Map(previous.wires.map((w) => [w.id, w]));

  doc.transact(() => {
    const boards = doc.getMap<string>(MAP_BOARDS);
    const assets = doc.getMap<string>(MAP_BOARD_ASSETS);
    const components = doc.getMap<string>(MAP_COMPONENTS);
    const props = doc.getMap<string>(MAP_COMPONENT_PROPS);
    const wires = doc.getMap<string>(MAP_WIRES);

    for (const board of current.boards) {
      const layout = JSON.stringify(serialiseBoard(board));
      if (boards.get(board.id) !== layout) boards.set(board.id, layout);
      const boardAssets = JSON.stringify(serialiseBoardAssets(board));
      if (assets.get(board.id) !== boardAssets) assets.set(board.id, boardAssets);
    }
    for (const id of previousBoards.keys()) {
      if (!current.boards.some((b) => b.id === id)) {
        boards.delete(id);
        assets.delete(id);
      }
    }

    for (const component of current.components) {
      const meta = JSON.stringify(collabComponentMeta(component));
      if (components.get(component.id) !== meta) components.set(component.id, meta);
      const authored = JSON.stringify(
        sanitiseComponentProperties(
          component.properties,
          livePropertyKeys(component.id),
        ),
      );
      if (props.get(component.id) !== authored) props.set(component.id, authored);
    }
    for (const id of previousComponents.keys()) {
      if (!current.components.some((c) => c.id === id)) {
        components.delete(id);
        props.delete(id);
      }
    }

    for (const wire of current.wires) {
      const raw = JSON.stringify(wire);
      if (wires.get(wire.id) !== raw) wires.set(wire.id, raw);
    }
    for (const id of previousWires.keys()) {
      if (!current.wires.some((w) => w.id === id)) wires.delete(id);
    }
  });
}

/** Apply the document's circuit state to the simulator store. */
export function applyCircuitSnapshot(doc: Y.Doc, previous: CircuitSnapshot): void {
  const store = useSimulatorStore.getState();
  const boardMap = doc.getMap<string>(MAP_BOARDS);
  const assetsMap = doc.getMap<string>(MAP_BOARD_ASSETS);
  const componentMap = doc.getMap<string>(MAP_COMPONENTS);
  const propsMap = doc.getMap<string>(MAP_COMPONENT_PROPS);
  const wireMap = doc.getMap<string>(MAP_WIRES);

  const currentBoardIds = new Set(boardMap.keys());
  const currentComponentIds = new Set(componentMap.keys());
  const currentWireIds = new Set(wireMap.keys());
  const previousBoards = new Map(previous.boards.map((b) => [b.id, b]));
  const previousComponents = new Map(previous.components.map((c) => [c.id, c]));
  const previousWires = new Map(previous.wires.map((w) => [w.id, w]));
  let changed = false;

  for (const [id, raw] of boardMap.entries()) {
    const layout = parseJson<Record<string, unknown>>(raw, {});
    const assets = parseJson<Record<string, unknown>>(assetsMap.get(id), {});
    const board = { ...layout, ...assets } as Partial<BoardInstance> & {
      boardKind: string;
      x: number;
      y: number;
    };
    const before = previousBoards.get(id);
    const exists = useSimulatorStore.getState().boards.some((b) => b.id === id);
    if (!exists) {
      store.addBoard(board.boardKind as BoardKind, board.x ?? 50, board.y ?? 50, id, {
        seedProject: false,
      });
      changed = true;
    }
    const layoutChanged =
      !before ||
      JSON.stringify(serialiseBoard(before)) !== JSON.stringify(layout);
    const assetsChanged =
      !before ||
      JSON.stringify(serialiseBoardAssets(before)) !== JSON.stringify(assets);
    if (!layoutChanged && !assetsChanged) continue;
    const patch: Partial<BoardInstance> = {};
    const fields = [
      'name',
      'x',
      'y',
      'rotation',
      'scale',
      'seatedOn',
      'activeFileGroupId',
      'languageMode',
      'serialBaudRate',
      'libraries',
      'boardOptions',
      'spiffsFiles',
      'sdFiles',
    ] as const;
    for (const key of fields) {
      if (board[key] !== undefined) (patch as Record<string, unknown>)[key] = board[key];
    }
    store.updateBoard(id, patch);
    changed = true;
  }
  for (const board of previous.boards) {
    if (!currentBoardIds.has(board.id)) {
      store.removeBoard(board.id);
      changed = true;
    }
  }

  for (const [id, raw] of componentMap.entries()) {
    const meta = parseJson<Record<string, unknown>>(raw, {});
    const properties = parseJson<Record<string, unknown>>(propsMap.get(id), {});
    const before = previousComponents.get(id);
    const exists = useSimulatorStore.getState().components.some((c) => c.id === id);
    if (!exists) {
      store.addComponent({
        id,
        metadataId: String(meta.metadataId ?? ''),
        x: Number(meta.x ?? 0),
        y: Number(meta.y ?? 0),
        properties,
      } as never);
      changed = true;
      continue;
    }
    const metaChanged =
      !before ||
      before.metadataId !== String(meta.metadataId ?? '') ||
      before.x !== Number(meta.x ?? 0) ||
      before.y !== Number(meta.y ?? 0);
    const previousAuthored = before
      ? sanitiseComponentProperties(before.properties, livePropertyKeys(id))
      : null;
    const propsChanged = !previousAuthored || JSON.stringify(previousAuthored) !== JSON.stringify(properties);
    if (metaChanged) {
      store.updateComponent(id, {
        metadataId: String(meta.metadataId ?? ''),
        x: Number(meta.x ?? 0),
        y: Number(meta.y ?? 0),
      });
      changed = true;
    }
    if (propsChanged) {
      store.applyRemoteComponentProps(id, properties);
      changed = true;
    }
  }
  for (const component of previous.components) {
    if (!currentComponentIds.has(component.id)) {
      store.removeComponent(component.id);
      changed = true;
    }
  }

  for (const [id, raw] of wireMap.entries()) {
    const wire = parseJson<Wire | null>(raw, null);
    if (!wire) continue;
    const before = previousWires.get(id);
    if (before && JSON.stringify(before) === JSON.stringify(wire)) continue;
    const exists = useSimulatorStore.getState().wires.some((w) => w.id === id);
    if (!exists) {
      const ids = new Set([
        ...useSimulatorStore.getState().components.map((c) => c.id),
        ...useSimulatorStore.getState().boards.map((b) => b.id),
      ]);
      if (!ids.has(wire.start.componentId) || !ids.has(wire.end.componentId)) continue;
      store.addWire(wire);
    } else {
      store.updateWire(id, wire);
    }
    changed = true;
  }
  for (const wire of previous.wires) {
    if (!currentWireIds.has(wire.id)) {
      store.removeWire(wire.id);
      changed = true;
    }
  }

  if (changed) useSimulatorStore.getState().clearHistory();
}

/** Subscribe the simulator store to a project document. */
export function startCircuitBridge(doc: Y.Doc): () => void {
  let previous = readCircuitSnapshot();
  let timer: number | null = null;
  let applyingRemote = false;

  const push = () => {
    timer = null;
    if (applyingRemote) return;
    const current = readCircuitSnapshot();
    // Yjs observers fire synchronously inside this transaction. Mark the
    // push as local so those observers do not classify our own edit as a
    // remote change (which would clear the local undo history).
    applyingRemote = true;
    try {
      syncCircuitSnapshotToDoc(doc, previous, current);
      previous = current;
    } finally {
      applyingRemote = false;
    }
  };

  const unsubscribe = useSimulatorStore.subscribe(() => {
    if (applyingRemote) return;
    if (timer === null) timer = window.setTimeout(push, 120);
  });

  const onDocChange = () => {
    if (applyingRemote) return;
    applyingRemote = true;
    try {
      applyCircuitSnapshot(doc, previous);
      previous = readCircuitSnapshot();
    } finally {
      applyingRemote = false;
    }
  };

  const boards = doc.getMap(MAP_BOARDS);
  const assets = doc.getMap(MAP_BOARD_ASSETS);
  const components = doc.getMap(MAP_COMPONENTS);
  const props = doc.getMap(MAP_COMPONENT_PROPS);
  const wires = doc.getMap(MAP_WIRES);
  boards.observe(onDocChange);
  assets.observe(onDocChange);
  components.observe(onDocChange);
  props.observe(onDocChange);
  wires.observe(onDocChange);
  const onPageHide = () => push();
  window.addEventListener('pagehide', onPageHide);

  return () => {
    if (timer !== null) window.clearTimeout(timer);
    unsubscribe();
    boards.unobserve(onDocChange);
    assets.unobserve(onDocChange);
    components.unobserve(onDocChange);
    props.unobserve(onDocChange);
    wires.unobserve(onDocChange);
    window.removeEventListener('pagehide', onPageHide);
  };
}
