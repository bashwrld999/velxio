/**
 * Circuit and compile tools for the AI panel.
 *
 * These run in the browser so they can reuse the canvas's own geometry:
 * `pinInfo` from the rendered elements, `boardPinPosition` for boards, and the
 * same auto-router a human-drawn wire uses. Edits go through the simulator
 * store, which the circuit bridge syncs into the shared document.
 */

import { createComponentFromMetadata } from '../../components/DynamicComponent';
import { runEditorCommand } from '../../lib/editorCommands';
import { ComponentRegistry } from '../../services/ComponentRegistry';
import { compileCode } from '../../services/compilation';
import { electricalCompileError } from './compileGate';
import { missingLibraryError } from './libraries';
import { slotByName, slotLayout } from './scene';
import {
  defaultWireColor,
  laneIndexFor,
  laneOffset,
  offsetWaypoints,
} from './wireLanes';
import {
  getBoardPinManager,
  useSimulatorStore,
} from '../../store/useSimulatorStore';
import { pinNameToArduinoPin } from '../../simulation/spice/collectPinStates';
import type { ComponentMetadata } from '../../types/component-metadata';
import {
  BOARD_KIND_LABELS,
  fqbnForLanguage,
  type BoardInstance,
  type BoardKind,
} from '../../types/board';
import type { Wire, WireEndpoint } from '../../types/wire';
import {
  collectSketchFilesForBoard,
  compileOptionsForBoard,
} from '../../utils/boardCompile';
import { boardBox, boardPinPosition, boardSize } from '../../utils/boardGeometry';
import { calculatePinPosition } from '../../utils/pinPositionCalculator';
import { readPinInfo } from '../../utils/readPinInfo';
import {
  collectComponentObstacles,
  routeAroundObstacles,
} from '../../utils/wireAutoRoute';
import { autoWireColor, normalizeWireWaypoints, previewElbow } from '../../utils/wireUtils';
import { isBreadboard } from '../../utils/breadboardNets';
import {
  auditWiring,
  type WiringAuditResult,
} from '../wiringAudit';
import { verifyCircuitFromStore } from '../../simulation/verify/verifyFromStore';
import {
  boxesOverlap,
  computeTidyLayout,
  findFreeCell,
  unionBoxes,
  type Box,
} from './layout';
import {
  argBoolean,
  argNumber,
  argString,
  fail,
  ok,
  type AgentTool,
  type ToolResult,
} from './types';

function pinsFor(id: string): string[] {
  if (typeof document === 'undefined') return [];
  const info = readPinInfo(document.getElementById(id));
  return info ? info.map((pin) => pin.name) : [];
}

/** Natural-language pin spellings the model reaches for before it has read
 *  the exact names ("anode" for A, "ground" for GND.1, …). */
const PIN_ALIASES: Record<string, string[]> = {
  anode: ['a', '+', 'anode'],
  cathode: ['c', 'k', '-', 'cathode'],
  positive: ['+', 'vcc', 'vdd', 'vin', 'a'],
  negative: ['-', 'gnd', 'vss', 'c'],
  gnd: ['gnd', 'gnd.1', 'gnd.2', 'gnd.3', 'vss', '-'],
  ground: ['gnd', 'gnd.1', 'gnd.2', 'gnd.3', 'vss', '-'],
  vcc: ['vcc', '5v', '3v3', '3.3v', 'vdd', 'vin'],
  vdd: ['vdd', 'vcc', '5v', '3v3', '3.3v'],
  '5v': ['5v', 'vcc', 'vdd', 'vin', 'vbus'],
  '3v3': ['3v3', '3.3v', 'vcc', 'vdd'],
  sda: ['sda', 'sdin', 'data'],
  scl: ['scl', 'sck', 'sclk', 'clock'],
};

/**
 * Map the name a model wrote to the element's real pin name. Exact names and
 * case differences win; then the pin description ("Anode"/"Cathode"), then a
 * punctuation-insensitive match, then the small alias table. Unknown names
 * come back unchanged so the caller can report the real pin list.
 */
function resolvePinName(elementId: string, pinName: string): string {
  const raw = pinName.trim();
  if (!raw || typeof document === 'undefined') return raw;
  const info = readPinInfo<{ name?: string; description?: string }>(
    document.getElementById(elementId),
  );
  if (!info || info.length === 0) return raw;

  const names = info
    .map((pin) => String(pin.name ?? ''))
    .filter((name) => name.length > 0);
  const lower = raw.toLowerCase();
  const exact = names.find((name) => name.toLowerCase() === lower);
  if (exact) return exact;

  const byDescription = info.find(
    (pin) => String(pin.description ?? '').toLowerCase() === lower,
  );
  if (byDescription?.name) return String(byDescription.name);

  const normalized = lower.replace(/[^a-z0-9]/g, '');
  const byNormalized = names.find(
    (name) => name.toLowerCase().replace(/[^a-z0-9]/g, '') === normalized,
  );
  if (byNormalized) return byNormalized;

  for (const alias of PIN_ALIASES[lower] ?? []) {
    const match = names.find((name) => name.toLowerCase() === alias);
    if (match) return match;
  }
  return raw;
}

/** The real pin names for an element, or an empty list when not mounted. */
function pinHint(elementId: string): string {
  const pins = pinsFor(elementId);
  return pins.length > 0 ? pins.slice(0, 20).join(', ') : '(not mounted yet)';
}

function truncate(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit)}\n… (truncated)` : value;
}

/** Keep the END of a serial log: boot banners and the latest output matter. */
function tailText(value: string, limit: number): string {
  return value.length > limit ? `… (truncated)\n${value.slice(-limit)}` : value;
}

function boardSerial(boardId: string): {
  running: boolean;
  output: string;
  compiled: boolean;
} {
  const board = useSimulatorStore.getState().boards.find((item) => item.id === boardId);
  return {
    running: Boolean(board?.running),
    output: board?.serialOutput ?? '',
    compiled: Boolean(board?.compiledProgram),
  };
}

function activeBoard(boardId?: string | null): BoardInstance | undefined {
  const state = useSimulatorStore.getState();
  if (boardId) return state.boards.find((board) => board.id === boardId);
  return state.boards.find((board) => board.id === state.activeBoardId) ?? state.boards[0];
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function componentLabel(component: { metadataId: string }): string {
  return ComponentRegistry.getInstance().getById(component.metadataId)?.name ?? component.metadataId;
}

/** Board metadata ids in components-metadata.json mapped to real board kinds. */
const BOARD_METADATA_TO_KIND: Record<string, BoardKind> = {
  'arduino-uno': 'arduino-uno',
  'arduino-nano': 'arduino-nano',
  'arduino-mega': 'arduino-mega',
  'esp32-devkit-v1': 'esp32',
};

const BOARD_KINDS = Object.keys(BOARD_KIND_LABELS) as BoardKind[];

function resolveBoardKind(raw: string): BoardKind | null {
  const value = raw.trim();
  if (!value) return null;
  if ((BOARD_KIND_LABELS as Record<string, string>)[value]) return value as BoardKind;
  const aliases: Record<string, BoardKind> = {
    'esp32-devkit': 'esp32',
    'esp32-devkit-v1': 'esp32',
    'wokwi-esp32-devkit-v1': 'esp32',
    esp32devkit: 'esp32',
    uno: 'arduino-uno',
    nano: 'arduino-nano',
    mega: 'arduino-mega',
    pico: 'raspberry-pi-pico',
    'raspberry-pi-pico-w': 'pi-pico-w',
  };
  const alias = aliases[value.toLowerCase()];
  if (alias) return alias;
  return (
    BOARD_KINDS.find(
      (kind) => BOARD_KIND_LABELS[kind].toLowerCase() === value.toLowerCase(),
    ) ?? null
  );
}

function nextBoardSpot(boardKind?: BoardKind): { x: number; y: number } {
  const state = useSimulatorStore.getState();
  if (state.boards.length === 0) {
    const parts = state.components.filter(
      (component) => !isBreadboard(component.metadataId),
    );
    const area = unionBoxes(parts.map((component) => measureComponentBox(component)));
    if (!area) return { x: 40, y: 40 };
    // Parts were added before their board: put the board to their left anyway
    // so the signal still flows right instead of the board landing on top of
    // the parts the model already placed.
    const width = boardKind ? boardSize(boardKind).w : 274;
    return {
      x: Math.max(20, Math.round(area.left - width - 80)),
      y: Math.round(area.top),
    };
  }
  const boxes = state.boards.map((board) => boardBox(board));
  const right = Math.max(...boxes.map((box) => box.left + box.w));
  const top = Math.min(...boxes.map((box) => box.top));
  return { x: Math.round(right + 60), y: Math.round(top) };
}

function addBoardFromArgs(args: unknown): ToolResult {
  const stopped = stoppedOrError();
  if (stopped) return stopped;
  const raw = argString(args, 'board_kind');
  if (!raw) return fail('board_kind is required.');
  const kind = resolveBoardKind(raw);
  if (!kind) {
    return fail(`Unknown board "${raw}". Supported: ${BOARD_KINDS.join(', ')}.`);
  }
  const spot = nextBoardSpot(kind);
  const id = useSimulatorStore.getState().addBoard(kind, spot.x, spot.y);
  return ok(
    JSON.stringify({ id, board_kind: kind, fqbn: fqbnForLanguage(kind, 'arduino') }),
    `added ${BOARD_KIND_LABELS[kind]} board`,
  );
}

function measureComponentBox(component: {
  id: string;
  x: number;
  y: number;
  properties?: Record<string, unknown>;
}): Box {
  if (typeof document === 'undefined') {
    return { left: component.x, top: component.y, w: 80, h: 80 };
  }
  const element = document.getElementById(component.id);
  const wrapper =
    (element?.closest('.dynamic-component-wrapper') as HTMLElement | null) ?? element;
  const width = wrapper instanceof HTMLElement ? wrapper.offsetWidth : 0;
  const height = wrapper instanceof HTMLElement ? wrapper.offsetHeight : 0;
  const rotation = Number(component.properties?.rotation) || 0;
  const quarterTurn = rotation % 180 !== 0;
  return {
    left: component.x,
    top: component.y,
    w: (quarterTurn ? height : width) || 80,
    h: (quarterTurn ? width : height) || 80,
  };
}

type SimulatorSnapshot = ReturnType<typeof useSimulatorStore.getState>;

/** Names that feed power/ground rather than carrying a signal. A row anchored
 *  on one of these would line the parts up with the wrong header. */
const POWER_PIN_PATTERN =
  /^(agnd|dgnd|gnd|5v|3v3|3\.3v|vin|vbus|vsys|vcc|vdd|avcc|aref|ioref|reset|pwr|power)/i;

function isPowerPin(pinName: string): boolean {
  return POWER_PIN_PATTERN.test(pinName);
}

/** Parts already plugged into a breadboard belong to it; they are not moved
 *  by placement or tidy (their wires are breadboard-hole wires). */
function seatedPartIds(state: SimulatorSnapshot): Set<string> {
  const seated = new Set<string>();
  for (const wire of state.wires) {
    if (!wire.bb) continue;
    seated.add(wire.start.componentId);
    seated.add(wire.end.componentId);
  }
  return seated;
}

function movableParts(state: SimulatorSnapshot) {
  const seated = seatedPartIds(state);
  return state.components.filter(
    (component) => !isBreadboard(component.metadataId) && !seated.has(component.id),
  );
}

/**
 * Y of the board signal pin the parts line up with: the highest wired GPIO,
 * else the board's own top header pin. Keeping the row on this height makes
 * board → part wires run straight across instead of dropping from the edge.
 */
function boardSignalAnchorY(state: SimulatorSnapshot): number | undefined {
  const boardIds = new Set(state.boards.map((board) => board.id));
  let anchor: number | undefined;
  for (const wire of state.wires) {
    for (const end of [wire.start, wire.end]) {
      if (!boardIds.has(end.componentId) || isPowerPin(end.pinName)) continue;
      anchor = anchor === undefined ? end.y : Math.min(anchor, end.y);
    }
  }
  if (anchor !== undefined || typeof document === 'undefined') return anchor;

  for (const board of state.boards) {
    const info = readPinInfo<{ name: string; x: number; y: number }>(
      document.getElementById(board.id),
    );
    if (!info) continue;
    for (const pin of info) {
      if (isPowerPin(pin.name)) continue;
      const position = boardPinPosition(board, pin.name);
      if (!position) continue;
      anchor = anchor === undefined ? position.y : Math.min(anchor, position.y);
    }
    if (anchor !== undefined) return anchor;
  }
  return undefined;
}

/**
 * Slot for one part in the same compact row the tidy pass builds, without
 * moving anything already on the canvas. Existing parts are measured and kept
 * in insertion order, so each new part drops into the next free slot — where
 * it would have been if the whole circuit had been laid out at once.
 */
function slotForPart(
  state: SimulatorSnapshot,
  part: { id: string; w: number; h: number },
  others: Array<{ id: string; box: Box }>,
): { x: number; y: number } {
  const area = unionBoxes(state.boards.map((board) => boardBox(board)));
  const anchorY = boardSignalAnchorY(state);
  const positions = computeTidyLayout(
    [
      ...others.map((item) => ({ id: item.id, w: item.box.w, h: item.box.h })),
      { id: part.id, w: part.w, h: part.h },
    ],
    area,
    anchorY,
  );
  const target = positions.get(part.id);
  if (!target) return { x: 40, y: 40 };

  const obstacles = [
    ...others.map((item) => item.box),
    ...state.boards.map((board) => boardBox(board)),
  ];
  const candidate: Box = { left: target.x, top: target.y, w: part.w, h: part.h };
  if (!obstacles.some((box) => boxesOverlap(candidate, box, 8))) return target;
  return findFreeCell(obstacles, { w: part.w, h: part.h }, target);
}

async function waitForMount(id: string): Promise<void> {
  if (typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') {
    return;
  }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const element = document.getElementById(id);
    if (element && element.offsetWidth > 0) return;
  }
}

/** Wait until every part of a batch is on the canvas and measurable. */
async function waitForAllMount(ids: string[]): Promise<void> {
  if (typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') {
    return;
  }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const mounted = ids.every((id) => {
      const element = document.getElementById(id);
      return !!element && element.offsetWidth > 0;
    });
    if (mounted) return;
  }
}

/**
 * Re-measure a just-added part once it is on the canvas and drop it into its
 * real slot. The initial estimate can only guess its width/height, and a
 * vertical resistor is nothing like a display.
 */
async function settleAddedPart(
  created: { id: string; x: number; y: number },
  fallback: { w: number; h: number },
): Promise<{ x: number; y: number }> {
  await waitForMount(created.id);
  const state = useSimulatorStore.getState();
  const component = state.components.find((item) => item.id === created.id);
  if (!component) return { x: created.x, y: created.y };

  const measured = measureComponentBox(component);
  const size = measured.w > 0 && measured.h > 0 ? measured : fallback;
  const others = movableParts(state)
    .filter((item) => item.id !== created.id)
    .map((item) => ({ id: item.id, box: measureComponentBox(item) }));
  const target = slotForPart(state, { id: created.id, w: size.w, h: size.h }, others);
  if (target.x === created.x && target.y === created.y) return target;

  // The add command captured this same object for redo; move it too so a
  // redo lands the part in its placed slot, not the provisional one.
  created.x = target.x;
  created.y = target.y;
  useSimulatorStore.getState().updateComponent(created.id, {
    x: target.x,
    y: target.y,
  });
  return target;
}

interface ChainStep {
  componentId: string;
  entryPin: string;
  exitPin?: string;
}

interface PartChain {
  boardPin: { x: number; y: number };
  steps: ChainStep[];
}

/** Pin position relative to the component's (x, y), rotation included. */
function pinOffset(
  component: { id: string; properties?: Record<string, unknown> },
  pinName: string,
): { x: number; y: number } | null {
  const rotation = Number(component.properties?.rotation) || 0;
  return calculatePinPosition(component.id, pinName, 6, 6, rotation);
}

/**
 * Every series path that starts at a board signal pin and walks through
 * parts until it reaches the board (usually a GND pin). This is the shape a
 * breadboard build has: one vertical column per GPIO, components in signal
 * order, ground at the bottom.
 */
function buildPartChains(state: SimulatorSnapshot): PartChain[] {
  const boardIds = new Set(state.boards.map((board) => board.id));
  const componentById = new Map(
    state.components.map((component) => [component.id, component]),
  );
  const movable = new Set(movableParts(state).map((component) => component.id));
  const byComponent = new Map<string, Wire[]>();
  for (const wire of state.wires) {
    if (wire.bb) continue;
    for (const end of [wire.start, wire.end]) {
      const list = byComponent.get(end.componentId) ?? [];
      list.push(wire);
      byComponent.set(end.componentId, list);
    }
  }

  const used = new Set<string>();
  const chains: PartChain[] = [];
  for (const wire of state.wires) {
    if (wire.bb || used.has(wire.id)) continue;
    const startOnBoard = boardIds.has(wire.start.componentId);
    const endOnBoard = boardIds.has(wire.end.componentId);
    if (startOnBoard === endOnBoard) continue; // part→part or board→board
    const boardEnd = startOnBoard ? wire.start : wire.end;
    const partEnd = startOnBoard ? wire.end : wire.start;
    if (isPowerPin(boardEnd.pinName)) continue;
    if (!movable.has(partEnd.componentId)) continue;

    used.add(wire.id);
    const steps: ChainStep[] = [];
    let componentId = partEnd.componentId;
    let entryPin = partEnd.pinName;

    while (movable.has(componentId)) {
      if (!componentById.has(componentId)) break;
      const edges = (byComponent.get(componentId) ?? []).filter(
        (candidate) => !candidate.bb && !used.has(candidate.id),
      );
      // Continue along another part before taking a wire back to the board.
      const next =
        edges.find((candidate) => {
          const otherId =
            candidate.start.componentId === componentId
              ? candidate.end.componentId
              : candidate.start.componentId;
          return movable.has(otherId);
        }) ?? edges[0];

      let exitPin: string | undefined;
      if (next) {
        used.add(next.id);
        exitPin =
          next.start.componentId === componentId ? next.start.pinName : next.end.pinName;
      }
      steps.push({ componentId, entryPin, exitPin });
      if (!next) break;

      const otherEnd = next.start.componentId === componentId ? next.end : next.start;
      if (!movable.has(otherEnd.componentId)) break;
      componentId = otherEnd.componentId;
      entryPin = otherEnd.pinName;
    }

    if (steps.length > 0) chains.push({ boardPin: boardEnd, steps });
  }
  return chains;
}

/**
 * Lay each chain out as a vertical column beside the board. Each part is
 * placed so its connecting pin sits exactly on the previous part's pin: the
 * wire between them is then a straight line instead of a loop around the
 * body. Columns are ordered by the board pin they start from, so the wires
 * do not cross each other.
 */
function chainPositions(state: SimulatorSnapshot): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  const chains = buildPartChains(state);
  if (chains.length === 0) return positions;
  const componentById = new Map(
    state.components.map((component) => [component.id, component]),
  );
  const area = unionBoxes(state.boards.map((board) => boardBox(board)));
  const columnGap = 72;
  const stackGap = 30;
  let columnX = area ? area.left + area.w + 64 : 64;

  chains.sort((a, b) => a.boardPin.x - b.boardPin.x || a.boardPin.y - b.boardPin.y);

  for (const chain of chains) {
    const steps = chain.steps.flatMap((step) => {
      const component = componentById.get(step.componentId);
      if (!component) return [];
      const box = measureComponentBox(component);
      const entry = pinOffset(component, step.entryPin);
      if (!entry) return [];
      const exit = step.exitPin ? pinOffset(component, step.exitPin) : null;
      return [{ step, box, entry, exit }];
    });
    if (steps.length === 0) continue;

    const columnWidth = Math.max(64, ...steps.map((step) => step.box.w));
    const centerX = columnX + columnWidth / 2;
    let previousExit: { x: number; y: number } | null = null;

    for (const { step, entry, exit } of steps) {
      const x: number =
        previousExit === null ? centerX - entry.x : previousExit.x - entry.x;
      const y: number =
        previousExit === null
          ? chain.boardPin.y - entry.y
          : previousExit.y + stackGap - entry.y;
      const position: { x: number; y: number } = { x: Math.round(x), y: Math.round(y) };
      positions.set(step.componentId, position);
      if (exit) {
        previousExit = { x: position.x + exit.x, y: position.y + exit.y };
      }
    }
    columnX += columnWidth + columnGap;
  }
  return positions;
}

/** Move parts to their chain positions without touching history: this is a
 *  layout adjustment, not a content edit, and it runs while the model wires
 *  a chain up. */
function applyChainPositions(state: SimulatorSnapshot): number {
  const positions = chainPositions(state);
  if (positions.size === 0) return 0;
  let moved = 0;
  useSimulatorStore.setState((current) => ({
    components: current.components.map((component) => {
      const position = positions.get(component.id);
      if (!position) return component;
      if (component.x === position.x && component.y === position.y) return component;
      moved += 1;
      return { ...component, x: position.x, y: position.y };
    }),
  }));
  if (moved > 0) useSimulatorStore.getState().recalculateAllWirePositions();
  return moved;
}

/** Resolve both endpoints and build one auto-routed AI wire. Shared by
 *  connect_pins and build_circuit so both produce identical shapes. */
function createAutoWire(
  state: SimulatorSnapshot,
  fromComponent: string,
  fromPin: string,
  toComponent: string,
  toPin: string,
  color?: string,
): { wire: Wire } | { error: string } {
  let start = endpointFor(fromComponent, fromPin);
  if (!start) {
    return {
      error: `Could not resolve ${fromComponent}:${fromPin}. Available pins: ${pinHint(
        fromComponent,
      )}. Known ids: ${knownIds()}.`,
    };
  }
  let end = endpointFor(toComponent, toPin);
  if (!end) {
    return {
      error: `Could not resolve ${toComponent}:${toPin}. Available pins: ${pinHint(
        toComponent,
      )}. Known ids: ${knownIds()}.`,
    };
  }
  let startPointEndpoint = start;
  let endPointEndpoint = end;
  const startBoard = state.boards.find(
    (board) => board.id === startPointEndpoint.componentId,
  );
  if (startBoard) {
    startPointEndpoint = nearestGroundPin(startBoard, startPointEndpoint, endPointEndpoint);
  }
  const endBoard = state.boards.find(
    (board) => board.id === endPointEndpoint.componentId,
  );
  if (endBoard) {
    endPointEndpoint = nearestGroundPin(endBoard, endPointEndpoint, startPointEndpoint);
  }

  const startPoint = { x: startPointEndpoint.x, y: startPointEndpoint.y };
  const endPoint = { x: endPointEndpoint.x, y: endPointEndpoint.y };
  const boardObstacles = state.boards.map((board) => {
    const box = boardBox(board);
    const margin = 16;
    return {
      x: box.left - margin,
      y: box.top - margin,
      w: box.w + margin * 2,
      h: box.h + margin * 2,
    };
  });
  const routed = routeAroundObstacles(
    startPoint,
    endPoint,
    [
      ...boardObstacles,
      ...collectComponentObstacles(state.components, [
        startPointEndpoint.componentId,
        endPointEndpoint.componentId,
      ]),
    ],
    [],
  );
  const elbow = previewElbow(startPoint, endPoint.x, endPoint.y);
  return {
    wire: {
      id: `wire_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      start: startPointEndpoint,
      end: endPointEndpoint,
      waypoints: normalizeWireWaypoints(
        startPoint,
        routed ?? (elbow ? [elbow] : []),
        endPoint,
      ),
      color: color || autoWireColor(end.pinName),
      autoRouted: true,
      aiRouted: true,
    },
  };
}

function endpointFor(componentId: string, pinName: string): WireEndpoint | null {
  const state = useSimulatorStore.getState();
  const board = state.boards.find((item) => item.id === componentId);
  if (board) {
    const resolved = resolvePinName(board.id, pinName);
    const position = boardPinPosition(board, resolved);
    return position ? { componentId, pinName: resolved, ...position } : null;
  }
  const component = state.components.find((item) => item.id === componentId);
  if (!component) return null;
  const resolved = resolvePinName(component.id, pinName);
  const rotation = Number(component.properties?.rotation) || 0;
  const position = calculatePinPosition(
    componentId,
    resolved,
    component.x + 6,
    component.y + 6,
    rotation,
  );
  return position ? { componentId, pinName: resolved, ...position } : null;
}

/** All GND pins are electrically the same; use the one nearest the other end
 *  so the ground wire does not loop across the board. */
function nearestGroundPin(
  board: BoardInstance,
  endpoint: WireEndpoint,
  target: WireEndpoint,
): WireEndpoint {
  if (!endpoint.pinName.startsWith('GND')) return endpoint;
  if (typeof document === 'undefined') return endpoint;
  const info = readPinInfo(document.getElementById(board.id));
  if (!info) return endpoint;
  const names = info
    .map((pin) => pin.name)
    .filter((name) => name === 'GND' || name.startsWith('GND.'));
  if (names.length <= 1) return endpoint;

  let best = endpoint;
  let bestDistance = Math.hypot(endpoint.x - target.x, endpoint.y - target.y);
  for (const name of names) {
    const position = boardPinPosition(board, name);
    if (!position) continue;
    const distance = Math.hypot(position.x - target.x, position.y - target.y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { componentId: board.id, pinName: name, ...position };
    }
  }
  return best;
}

function knownIds(): string {
  const state = useSimulatorStore.getState();
  return [...state.boards.map((board) => board.id), ...state.components.map((c) => c.id)].join(', ');
}

/** Run the shared wiring audit against the live canvas. Geometry comes from
 *  the mounted elements; a board/part that is not in the DOM yet is trusted
 *  rather than reported as a bad pin. */
function runWiringAudit(): WiringAuditResult {
  const state = useSimulatorStore.getState();
  return auditWiring(
    {
      boards: state.boards.map((board) => ({ id: board.id, boardKind: board.boardKind })),
      components: state.components.map((component) => ({
        id: component.id,
        metadataId: component.metadataId,
        properties: component.properties,
      })),
      wires: state.wires.map((wire) => ({
        id: wire.id,
        start: wire.start,
        end: wire.end,
        bb: wire.bb,
      })),
    },
    {
      boardPinExists: (auditBoard, pinName) => {
        const board = useSimulatorStore
          .getState()
          .boards.find((item) => item.id === auditBoard.id);
        if (!board) return true;
        if (typeof document !== 'undefined' && !document.getElementById(board.id)) {
          return true; // not mounted yet: do not invent a failure
        }
        return boardPinPosition(board, pinName) !== null;
      },
      componentPinExists: (auditComponent, pinName) => {
        if (isBreadboard(auditComponent.metadataId)) return true;
        if (
          typeof document !== 'undefined' &&
          !document.getElementById(auditComponent.id)
        ) {
          return true;
        }
        const pins = pinsFor(auditComponent.id);
        if (pins.length > 0 && pins.includes(pinName)) return true;
        // Fall through to the resolver so legacy pin spellings that the
        // canvas already understands (GND.1 -> GND, D13 -> 13) stay valid.
        return endpointFor(auditComponent.id, pinName) !== null;
      },
      componentPins: (auditComponent) => {
        if (isBreadboard(auditComponent.metadataId)) return null;
        const pins = pinsFor(auditComponent.id);
        return pins.length > 0 ? pins : null;
      },
      isWiringSurface: (auditComponent) => isBreadboard(auditComponent.metadataId),
    },
  );
}

/** The canvas refuses wire gestures while a simulation runs; mirror that. */
function stoppedOrError(): ToolResult | null {
  if (useSimulatorStore.getState().running) {
    return fail('The simulation is running. Ask the user to press Stop before changing the circuit.');
  }
  return null;
}

export const circuitTools: AgentTool[] = [
  {
    name: 'read_circuit',
    description:
      'Read the current circuit: boards, components (with their available pin names), and wires.',
    parameters: {
      type: 'object',
      properties: {
        slot: { type: 'string', description: 'Only parts in this scene slot or group' },
        type: { type: 'string', description: 'Only this metadata id, e.g. led' },
        board_id: { type: 'string', description: 'Only parts wired to this board' },
        limit: { type: 'number', description: 'Maximum parts to return (default 40, max 200)' },
        offset: { type: 'number', description: 'Skip this many parts (pagination)' },
      },
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const state = useSimulatorStore.getState();
      const slot = argString(args, 'slot');
      const type = argString(args, 'type');
      const boardId = argString(args, 'board_id');
      const limit = Math.min(200, Math.max(1, argNumber(args, 'limit') ?? 40));
      const offset = Math.max(0, argNumber(args, 'offset') ?? 0);

      let candidates = state.components;
      if (type) candidates = candidates.filter((c) => c.metadataId === type);
      if (slot) {
        candidates = candidates.filter(
          (c) => String(c.properties?.slot ?? 'unassigned') === slot,
        );
      }
      if (boardId) {
        const connected = new Set<string>();
        for (const wire of state.wires) {
          if (wire.start.componentId === boardId) connected.add(wire.end.componentId);
          if (wire.end.componentId === boardId) connected.add(wire.start.componentId);
        }
        candidates = candidates.filter((c) => connected.has(c.id));
      }

      const total = candidates.length;
      const page = candidates.slice(offset, offset + limit);
      const shownIds = new Set(page.map((component) => component.id));
      const boardIds = new Set(state.boards.map((board) => board.id));
      const boards = state.boards.map((board) => ({
        id: board.id,
        boardKind: board.boardKind,
        x: board.x,
        y: board.y,
        rotation: board.rotation ?? 0,
        pins: pinsFor(board.id),
      }));
      const components = page.map((component) => ({
        id: component.id,
        metadataId: component.metadataId,
        x: component.x,
        y: component.y,
        properties: component.properties,
        pins: pinsFor(component.id),
      }));
      const wires = state.wires
        .filter(
          (wire) =>
            (shownIds.has(wire.start.componentId) ||
              boardIds.has(wire.start.componentId)) &&
            (shownIds.has(wire.end.componentId) || boardIds.has(wire.end.componentId)),
        )
        .map((wire) => ({
          id: wire.id,
          start: { componentId: wire.start.componentId, pinName: wire.start.pinName },
          end: { componentId: wire.end.componentId, pinName: wire.end.pinName },
          color: wire.color,
        }));
      return ok(
        JSON.stringify({ total, shown: components.length, boards, components, wires }),
        `read ${components.length} of ${total} parts and ${wires.length} wires`,
      );
    },
  },
  {
    name: 'search_components',
    description:
      'Find parts and boards by name, tag, or description. `kind` says whether the result goes to add_component or add_board.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const query = argString(args, 'query');
      if (!query) return fail('query is required.');
      const results = ComponentRegistry.getInstance()
        .search(query)
        .slice(0, 8)
        .map((component) => {
          const isBoard = component.category === 'boards';
          return {
            id: component.id,
            name: component.name,
            category: component.category,
            pinCount: component.pinCount,
            kind: isBoard ? 'board' : 'component',
            ...(isBoard
              ? { board_kind: BOARD_METADATA_TO_KIND[component.id] ?? component.id }
              : {}),
          };
        });
      return ok(
        JSON.stringify({ components: results }),
        `found ${results.length} components`,
      );
    },
  },
  {
    name: 'add_board',
    description:
      'Add a microcontroller board (Arduino, ESP32, Pico, Raspberry Pi, STM32) to the canvas. Use this instead of add_component for the board itself.',
    parameters: {
      type: 'object',
      properties: {
        board_kind: {
          type: 'string',
          description: `Board kind, e.g. arduino-uno. Supported: ${BOARD_KINDS.join(', ')}`,
        },
      },
      required: ['board_kind'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      return addBoardFromArgs(args);
    },
  },
  {
    name: 'add_component',
    description:
      'Add a part (LED, resistor, sensor, display) by metadata id. The canvas places it beside the board; once you wire it, it settles into a vertical column with the rest of its chain so the circuit stays neat without a tidy pass. Boards are added with add_board.',
    parameters: {
      type: 'object',
      properties: {
        metadata_id: { type: 'string', description: 'Component metadata id, e.g. led' },
        properties: { type: 'object', description: 'Authored properties, e.g. {"color":"red"}' },
        slot: { type: 'string', description: 'Scene slot, e.g. vehicle-n' },
      },
      required: ['metadata_id'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const metadataId = argString(args, 'metadata_id');
      if (!metadataId) return fail('metadata_id is required.');
      const stopped = stoppedOrError();
      if (stopped) return stopped;
      const registry = ComponentRegistry.getInstance();
      const metadata: ComponentMetadata | undefined = registry.getById(metadataId);
      if (!metadata) {
        const similar = registry
          .search(metadataId)
          .slice(0, 5)
          .map((component) => `${component.id} (${component.name})`);
        return fail(
          `Unknown component "${metadataId}". Similar: ${similar.join(', ') || 'none'}.`,
        );
      }
      if (metadata.category === 'boards') {
        const kind =
          BOARD_METADATA_TO_KIND[metadata.id] ?? resolveBoardKind(metadata.id);
        if (!kind) {
          return fail(
            `"${metadataId}" is a board. Use add_board with a supported board_kind.`,
          );
        }
        const spot = nextBoardSpot(kind);
        const id = useSimulatorStore.getState().addBoard(kind, spot.x, spot.y);
        return ok(
          JSON.stringify({ id, board_kind: kind, added_as: 'board' }),
          `added ${metadata.name} board`,
        );
      }
      // Displays are wider than small parts. The estimate only picks the
      // first slot; settleAddedPart re-measures the mounted element and
      // refines it, like every later part does.
      const size =
        metadata.category === 'displays' ? { w: 220, h: 140 } : { w: 120, h: 120 };
      const state = useSimulatorStore.getState();
      const others = movableParts(state).map((component) => ({
        id: component.id,
        box: measureComponentBox(component),
      }));
      const spot = slotForPart(state, { id: 'pending', ...size }, others);
      const created = createComponentFromMetadata(metadata, spot.x, spot.y);
      const extra = (args as { properties?: Record<string, unknown> }).properties;
      if (extra && typeof extra === 'object') {
        created.properties = { ...created.properties, ...extra };
      }
      const slotName =
        typeof (args as { slot?: unknown }).slot === 'string'
          ? String((args as { slot?: unknown }).slot).trim()
          : '';
      if (slotName) created.properties = { ...created.properties, slot: slotName };
      useSimulatorStore.getState().recordAddComponent(created as never);
      const scene = slotByName(
        typeof (args as { slot?: unknown }).slot === 'string'
          ? String((args as { slot?: unknown }).slot).trim()
          : '',
      );
      const placed = scene ? { x: scene.x, y: scene.y } : await settleAddedPart(created, size);
      if (scene) {
        useSimulatorStore.setState((current) => ({
          components: current.components.map((component) =>
            component.id === created.id
              ? { ...component, x: scene.x, y: scene.y }
              : component,
          ),
        }));
      }
      return ok(
        JSON.stringify({
          id: created.id,
          metadataId: created.metadataId,
          x: placed.x,
          y: placed.y,
        }),
        `added ${metadata.name}`,
      );
    },
  },
  {
    name: 'build_circuit',
    description:
      'Build a whole circuit in one call: add many parts and all their wires together. Use short refs (led1, r1) for new parts and refer to them in wires; existing board/component ids also work. One atomic edit, laid out as tidy columns, and it returns any new part left unwired. Prefer this over repeated add_component/connect_pins calls for a new circuit.',
    parameters: {
      type: 'object',
      properties: {
        components: {
          type: 'array',
          description: 'Parts to add.',
          items: {
            type: 'object',
            properties: {
              ref: { type: 'string', description: 'Short unique name used by wires, e.g. led1' },
              metadata_id: { type: 'string', description: 'Component metadata id, e.g. led' },
              properties: {
                type: 'object',
                description: 'Authored properties, e.g. {"value":"220"}',
              },
              slot: {
                type: 'string',
                description: 'Scene slot, e.g. vehicle-n or ped-north-left',
              },
            },
            required: ['ref', 'metadata_id'],
            additionalProperties: false,
          },
        },
        wires: {
          type: 'array',
          description: 'Connections between refs or existing board/component ids.',
          items: {
            type: 'object',
            properties: {
              from: { type: 'string' },
              from_pin: { type: 'string' },
              to: { type: 'string' },
              to_pin: { type: 'string' },
              color: { type: 'string' },
            },
            required: ['from', 'from_pin', 'to', 'to_pin'],
            additionalProperties: false,
          },
        },
      },
      required: ['components'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const stopped = stoppedOrError();
      if (stopped) return stopped;
      const payload = args as {
        components?: Array<Record<string, unknown>>;
        wires?: Array<Record<string, unknown>>;
      };
      const rawComponents = Array.isArray(payload.components) ? payload.components : [];
      const rawWires = Array.isArray(payload.wires) ? payload.wires : [];
      if (rawComponents.length === 0) {
        return fail('components must contain at least one part. Use add_board for a board.');
      }

      const state = useSimulatorStore.getState();
      const registry = ComponentRegistry.getInstance();
      const existingIds = new Set([
        ...state.boards.map((board) => board.id),
        ...state.components.map((component) => component.id),
      ]);
      const refToId = new Map<string, string>();
      const errors: string[] = [];
      const prepared: Array<{
        ref: string;
        metadata: ComponentMetadata;
        properties: Record<string, unknown>;
        slot: string;
      }> = [];

      for (const raw of rawComponents) {
        const ref = String(raw.ref ?? '').trim();
        const metadataId = String(raw.metadata_id ?? raw.type ?? '').trim();
        if (!ref) {
          errors.push('Every component needs a ref such as "led1".');
          continue;
        }
        if (refToId.has(ref) || existingIds.has(ref)) {
          errors.push(`Duplicate ref "${ref}".`);
          continue;
        }
        const metadata = registry.getById(metadataId);
        if (!metadata) {
          errors.push(`Unknown component "${metadataId}".`);
          continue;
        }
        if (metadata.category === 'boards') {
          errors.push(`"${metadataId}" is a board; use add_board first.`);
          continue;
        }
        const properties =
          raw.properties && typeof raw.properties === 'object'
            ? (raw.properties as Record<string, unknown>)
            : {};
        const slot = typeof raw.slot === 'string' ? raw.slot.trim() : '';
        prepared.push({ ref, metadata, properties, slot });
        refToId.set(ref, ref);
      }
      if (errors.length > 0) return fail(errors.join(' '));

      // Provisional row: the chain layout replaces these once the wires land.
      const layoutItems = movableParts(state).map((component) => ({
        id: component.id,
        box: measureComponentBox(component),
      }));
      const additions = prepared.map(({ ref, metadata, properties, slot }) => {
        const size =
          metadata.category === 'displays' ? { w: 220, h: 140 } : { w: 120, h: 120 };
        const spot = slotForPart(state, { id: ref, ...size }, layoutItems);
        layoutItems.push({
          id: ref,
          box: { left: spot.x, top: spot.y, w: size.w, h: size.h },
        });
        const created = createComponentFromMetadata(metadata, spot.x, spot.y);
        created.properties = { ...created.properties, ...properties };
        if (slot) created.properties = { ...created.properties, slot };
        refToId.set(ref, created.id);
        return created;
      });
      const newIds = new Set(additions.map((created) => created.id));
      useSimulatorStore.setState((current) => ({
        components: [...current.components, ...(additions as never[])],
      }));
      await waitForAllMount(additions.map((created) => created.id));

      // Validate every wire before applying any, so a bad pin does not leave
      // half a circuit behind.
      const wires: Wire[] = [];
      const wireErrors: string[] = [];
      for (const raw of rawWires) {
        const from = String(raw.from ?? '');
        const fromPin = String(raw.from_pin ?? '');
        const to = String(raw.to ?? '');
        const toPin = String(raw.to_pin ?? '');
        if (!from || !fromPin || !to || !toPin) {
          wireErrors.push('Every wire needs from, from_pin, to and to_pin.');
          continue;
        }
        const built = createAutoWire(
          useSimulatorStore.getState(),
          refToId.get(from) ?? from,
          fromPin,
          refToId.get(to) ?? to,
          toPin,
          typeof raw.color === 'string'
            ? raw.color
            : defaultWireColor(fromPin, toPin),
        );
        if ('error' in built) {
          wireErrors.push(built.error);
          continue;
        }
        wires.push(built.wire);
      }
      // Partial failure: keep the parts that were added and the wires that
      // validated, and report the rejected entries. Re-emitting the whole
      // batch would defeat the batching that keeps a 49-LED build inside the
      // model's output budget.


      const placeInSlots = () => {
        // Every slotted part, not just this batch: a later batch must not
        // re-column the parts an earlier batch already placed.
        const groups = new Map<
          string,
          Array<{ id: string; w: number; h: number }>
        >();
        for (const component of useSimulatorStore.getState().components) {
          const name = component.properties?.slot;
          if (typeof name !== 'string' || !name.trim()) continue;
          const box = measureComponentBox(component);
          const list = groups.get(name) ?? [];
          list.push({ id: component.id, w: box.w, h: box.h });
          groups.set(name, list);
        }
        const updates = new Map<string, { x: number; y: number }>();
        for (const [name, items] of groups) {
          const scene = slotByName(name);
          if (!scene) continue;
          for (const [id, position] of slotLayout(scene, items)) {
            updates.set(id, position);
          }
        }
        if (updates.size === 0) return;
        useSimulatorStore.setState((current) => ({
          components: current.components.map((component) => {
            const position = updates.get(component.id);
            return position ? { ...component, x: position.x, y: position.y } : component;
          }),
        }));
      };

      if (wires.length > 0) {
        const wireIds = new Set(wires.map((wire) => wire.id));
        useSimulatorStore.setState((current) => ({
          wires: [...current.wires, ...wires],
        }));
        applyChainPositions(useSimulatorStore.getState());
        useSimulatorStore.getState().recalculateAllWirePositions();
        placeInSlots();
        useSimulatorStore.getState().recalculateAllWirePositions();

        // Bundles leaving one pin run side by side; mark them so a later
        // recalculation keeps the offset instead of re-routing over it.
        const lanes = laneIndexFor(wires);
        if ([...lanes.values()].some((index) => index > 0)) {
          useSimulatorStore.setState((current) => ({
            wires: current.wires.map((wire) => {
              const index = lanes.get(wire.id) ?? 0;
              if (index === 0) return wire;
              return {
                ...wire,
                autoRouted: false,
                waypoints: offsetWaypoints(wire.waypoints ?? [], laneOffset(index)),
              };
            }),
          }));
        }

        // One undo step for the whole build.
        const finalComponents = useSimulatorStore
          .getState()
          .components.filter((component) => newIds.has(component.id));
        const finalWires = useSimulatorStore
          .getState()
          .wires.filter((wire) => wireIds.has(wire.id));
        const removeBuilt = (current: typeof state) => ({
          components: current.components.filter((component) => !newIds.has(component.id)),
          wires: current.wires.filter(
            (wire) =>
              !wireIds.has(wire.id) &&
              !newIds.has(wire.start.componentId) &&
              !newIds.has(wire.end.componentId),
          ),
        });
        useSimulatorStore.getState().pushCommand(
          {
            description: `Build ${additions.length}-part circuit`,
            execute: () =>
              useSimulatorStore.setState((current) => ({
                components: [
                  ...current.components.filter((component) => !newIds.has(component.id)),
                  ...finalComponents,
                ],
                wires: [
                  ...current.wires.filter((wire) => !wireIds.has(wire.id)),
                  ...finalWires,
                ],
              })),
            undo: () => useSimulatorStore.setState(removeBuilt),
          },
          { applyNow: false },
        );
      }

      if (wires.length === 0) placeInSlots();

      const wired = new Set<string>();
      for (const wire of wires) {
        wired.add(wire.start.componentId);
        wired.add(wire.end.componentId);
      }
      const byRef = new Map([...refToId.entries()].map(([ref, id]) => [id, ref]));
      const components = additions.map((created) => ({
        ref: byRef.get(created.id),
        id: created.id,
        metadataId: created.metadataId,
      }));
      const unwired = additions
        .filter((created) => !wired.has(created.id))
        .map((created) => byRef.get(created.id) ?? created.id);
      return ok(
        JSON.stringify({
          components,
          wires: wires.length,
          unwired,
          errors: wireErrors,
        }),
        wireErrors.length > 0
          ? `built ${additions.length} parts and ${wires.length} wires with ${wireErrors.length} rejected connection(s)`
          : `built ${additions.length} parts and ${wires.length} wires`,
      );
    },
  },
  {
    name: 'tidy_circuit',
    description:
      'Re-pack every wired chain into its own vertical column beside the board (components in signal order, ground at the bottom) and re-route the auto-created wires. Unconnected parts go in a row past the last column. Moves all parts, including manually placed ones. Use only when the user explicitly asks to tidy or rearrange the circuit.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, _ctx) {
      const stopped = stoppedOrError();
      if (stopped) return stopped;
      const state = useSimulatorStore.getState();
      const movable = movableParts(state);
      if (movable.length === 0) {
        return ok(JSON.stringify({ moved: 0 }), 'nothing to tidy');
      }
      const area = unionBoxes(state.boards.map((board) => boardBox(board)));
      const positions = chainPositions(state);
      const leftovers = movable.filter((component) => !positions.has(component.id));
      if (positions.size === 0) {
        // Nothing is wired yet: keep the parts in a compact row.
        for (const [id, position] of computeTidyLayout(
          movable.map((component) => {
            const box = measureComponentBox(component);
            return { id: component.id, w: box.w, h: box.h };
          }),
          area,
          boardSignalAnchorY(state),
        )) {
          positions.set(id, position);
        }
      } else if (leftovers.length > 0) {
        // Unconnected parts go in a row past the last column.
        const chainedBoxes = [...positions.entries()].map(([id, position]) => {
          const component = state.components.find((item) => item.id === id);
          const box = component
            ? measureComponentBox(component)
            : { left: position.x, top: position.y, w: 80, h: 80 };
          return { ...box, left: position.x, top: position.y };
        });
        const packedArea = unionBoxes([...state.boards.map((board) => boardBox(board)), ...chainedBoxes]);
        for (const [id, position] of computeTidyLayout(
          leftovers.map((component) => {
            const box = measureComponentBox(component);
            return { id: component.id, w: box.w, h: box.h };
          }),
          packedArea,
          boardSignalAnchorY(state),
        )) {
          positions.set(id, position);
        }
      }
      const before = state.components.map((component) => ({
        id: component.id,
        x: component.x,
        y: component.y,
      }));
      const apply = (layout: Array<{ id: string; x: number; y: number }>) => {
        const byId = new Map(layout.map((position) => [position.id, position]));
        useSimulatorStore.setState((current) => ({
          components: current.components.map((component) => {
            const position = byId.get(component.id);
            return position
              ? { ...component, x: position.x, y: position.y }
              : component;
          }),
        }));
        useSimulatorStore.getState().recalculateAllWirePositions();
      };
      const after = [...positions.entries()].map(([id, position]) => ({
        id,
        x: position.x,
        y: position.y,
      }));
      const changed = after.some((position) => {
        const current = state.components.find((component) => component.id === position.id);
        return current ? current.x !== position.x || current.y !== position.y : false;
      });
      if (!changed) return ok(JSON.stringify({ moved: 0 }), 'already tidy');
      apply(after);
      useSimulatorStore.getState().pushCommand(
        {
          description: 'Tidy circuit',
          execute: () => apply(after),
          undo: () => apply(before),
        },
        { applyNow: false },
      );
      if (typeof requestAnimationFrame === 'function') {
        // Two frames: one for the positions to render, one for the canvas to
        // measure them before fitting the view around the whole circuit.
        requestAnimationFrame(() => {
          requestAnimationFrame(() => runEditorCommand('view.fit'));
        });
      }
      return ok(JSON.stringify({ moved: movable.length }), `tidied ${movable.length} parts`);
    },
  },
  {
    name: 'set_component_property',
    description:
      'Change one authored property of a component (for example an LED colour or a resistor value).',
    parameters: {
      type: 'object',
      properties: {
        component_id: { type: 'string' },
        property: { type: 'string' },
        value: {},
      },
      required: ['component_id', 'property', 'value'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const id = argString(args, 'component_id');
      const property = argString(args, 'property');
      const value = (args as { value?: unknown }).value;
      if (!id || !property || value === undefined) {
        return fail('component_id, property and value are required.');
      }
      const stopped = stoppedOrError();
      if (stopped) return stopped;
      const state = useSimulatorStore.getState();
      const component = state.components.find((item) => item.id === id);
      if (!component) return fail(`No component "${id}". Known ids: ${knownIds()}.`);
      state.updateComponent(id, {
        properties: { ...component.properties, [property]: value },
      });
      return ok(
        JSON.stringify({ id, property, value }),
        `set ${componentLabel(component)}.${property}`,
      );
    },
  },
  {
    name: 'remove_component',
    description: 'Remove a component (and its attached wires) from the canvas.',
    parameters: {
      type: 'object',
      properties: { component_id: { type: 'string' } },
      required: ['component_id'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const id = argString(args, 'component_id');
      if (!id) return fail('component_id is required.');
      const stopped = stoppedOrError();
      if (stopped) return stopped;
      const state = useSimulatorStore.getState();
      if (!state.components.some((item) => item.id === id)) {
        return fail(`No component "${id}". Known ids: ${knownIds()}.`);
      }
      state.recordRemoveComponent(id);
      state.recalculateAllWirePositions();
      return ok(JSON.stringify({ removed: id }), `removed ${id}`);
    },
  },
  {
    name: 'connect_pins',
    description:
      'Connect two pins with a wire. Both components must already exist on the canvas; use read_circuit for pin names.',
    parameters: {
      type: 'object',
      properties: {
        from_component: { type: 'string' },
        from_pin: { type: 'string' },
        to_component: { type: 'string' },
        to_pin: { type: 'string' },
        color: { type: 'string' },
      },
      required: ['from_component', 'from_pin', 'to_component', 'to_pin'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const fromComponent = argString(args, 'from_component');
      const fromPin = argString(args, 'from_pin');
      const toComponent = argString(args, 'to_component');
      const toPin = argString(args, 'to_pin');
      if (!fromComponent || !fromPin || !toComponent || !toPin) {
        return fail('from_component, from_pin, to_component and to_pin are required.');
      }
      const stopped = stoppedOrError();
      if (stopped) return stopped;
      const state = useSimulatorStore.getState();
      const built = createAutoWire(
        state,
        fromComponent,
        fromPin,
        toComponent,
        toPin,
        argString(args, 'color') ?? undefined,
      );
      if ('error' in built) return fail(built.error);
      const wire = built.wire;
      state.addWire(wire);
      state.recalculateAllWirePositions();
      // As soon as the chain closes, place its parts in the column layout so
      // the model never leaves the canvas messy for a separate tidy pass.
      applyChainPositions(useSimulatorStore.getState());
      return ok(
        JSON.stringify({
          wire_id: wire.id,
          from: `${fromComponent}:${wire.start.pinName}`,
          to: `${toComponent}:${wire.end.pinName}`,
        }),
        `connected ${wire.start.pinName} → ${wire.end.pinName}`,
      );
    },
  },
  {
    name: 'remove_wire',
    description: 'Remove a wire by id (from read_circuit).',
    parameters: {
      type: 'object',
      properties: { wire_id: { type: 'string' } },
      required: ['wire_id'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const id = argString(args, 'wire_id');
      if (!id) return fail('wire_id is required.');
      const stopped = stoppedOrError();
      if (stopped) return stopped;
      const state = useSimulatorStore.getState();
      if (!state.wires.some((wire) => wire.id === id)) {
        return fail(`No wire "${id}".`);
      }
      state.removeWire(id);
      state.recalculateAllWirePositions();
      return ok(JSON.stringify({ removed: id }), `removed wire ${id}`);
    },
  },
  {
    name: 'check_wiring',
    description:
      'Audit the canvas wiring: every part must have its required pins connected, every wire endpoint must resolve, and a board that drives external parts needs a common ground. Returns blocking issues and next actions. Compile refuses while the audit is incomplete.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, _ctx) {
      const report = runWiringAudit();
      return ok(
        JSON.stringify(report),
        report.complete
          ? `wiring complete (${report.wire_count} wires)`
          : `wiring incomplete: ${report.blocking_issues.length} issue(s)`,
      );
    },
  },
  {
    name: 'verify_circuit',
    description:
      'Run the electrical pre-flight check on the wired canvas with the ngspice solver: short circuits, source conflicts, LED overcurrent, resistor overpower, over-voltage and missing return paths. Errors mean the circuit would fail or damage a part; warnings are hints. Call before reporting a circuit as done.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, _ctx) {
      const result = await verifyCircuitFromStore();
      if (!result) {
        return ok(
          JSON.stringify({
            available: false,
            message:
              'Nothing to verify yet: add a board or a supply, or the solver could not converge.',
          }),
          'nothing to verify',
        );
      }
      return ok(
        JSON.stringify({
          available: true,
          componentsChecked: result.componentsChecked,
          errors: result.errors.slice(0, 12),
          warnings: result.warnings.slice(0, 12),
        }),
        result.errors.length > 0
          ? `${result.errors.length} electrical error(s)`
          : 'circuit verified',
      );
    },
  },
  {
    name: 'compile',
    description:
      'Compile the project for its board and return the toolchain output. Call after editing code. Refused while check_wiring reports blocking issues, and refused when verify_circuit reports an electrical error.',
    parameters: {
      type: 'object',
      properties: {
        board_id: { type: 'string', description: 'Optional board id; defaults to the active board' },
      },
      additionalProperties: false,
    },
    async run(args, _ctx): Promise<ToolResult> {
      const state = useSimulatorStore.getState();
      const requested = argString(args, 'board_id');
      const board: BoardInstance | undefined = requested
        ? state.boards.find((item) => item.id === requested)
        : state.boards.find((item) => item.id === state.activeBoardId) ?? state.boards[0];
      if (!board) {
        return fail(
          'There is no board on the canvas. Call add_board first, for example board_kind "arduino-uno".',
        );
      }
      const audit = runWiringAudit();
      if (!audit.complete) {
        return fail(
          `Compile refused: the circuit is not fully wired. ${audit.next_actions.join(
            ' ',
          )} Call check_wiring for the full report.`,
        );
      }
      const electrical = electricalCompileError(await verifyCircuitFromStore());
      if (electrical) return fail(electrical);
      const fqbn = fqbnForLanguage(board.boardKind, board.languageMode);
      if (!fqbn) return fail(`No compiler is available for ${board.boardKind}.`);

      const result = await compileCode(
        collectSketchFilesForBoard(board),
        fqbn,
        null,
        undefined,
        compileOptionsForBoard(board, { initiatedBy: 'agent' }),
      );
      if (result.success) {
        const program = result.hex_content ?? result.binary_content;
        if (program) {
          useSimulatorStore.getState().compileBoardProgram(board.id, program);
        }
      }
      const missing = result.success
        ? null
        : missingLibraryError(result.stderr ?? '');
      const payload = {
        success: result.success,
        stdout: truncate(result.stdout ?? '', 4_000),
        stderr: missing ?? truncate(result.stderr ?? '', 4_000),
      };
      return ok(
        JSON.stringify(payload),
        result.success ? 'compiled successfully' : 'compile failed',
      );
    },
  },
  {
    name: 'run_simulation',
    description:
      'Start the compiled firmware on a board, wait for serial output, and return it. Use after a successful compile to check the circuit really behaves; observe_ms controls how long to collect output (default 1500).',
    parameters: {
      type: 'object',
      properties: {
        board_id: { type: 'string', description: 'Optional board id; defaults to the active board' },
        observe_ms: { type: 'number', description: 'How long to collect serial output, 0-8000' },
      },
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const boardId = argString(args, 'board_id');
      const board = activeBoard(boardId);
      if (!board) return fail('There is no board on the canvas. Call add_board first.');
      if (!board.compiledProgram) {
        return fail(
          `Board ${board.id} has no compiled firmware. Call compile first, then run_simulation.`,
        );
      }
      if (!board.running) {
        useSimulatorStore.getState().startBoard(board.id);
      }
      const requested = Number((args as { observe_ms?: unknown }).observe_ms);
      const observe = Number.isFinite(requested)
        ? Math.min(8000, Math.max(0, requested))
        : 1500;
      if (observe > 0) await waitMs(observe);

      const live = boardSerial(board.id);
      return ok(
        JSON.stringify({
          board_id: board.id,
          running: live.running,
          serial_length: live.output.length,
          serial_output: tailText(live.output, 4_000),
        }),
        live.running ? `running ${board.id}` : `started ${board.id}`,
      );
    },
  },
  {
    name: 'get_simulation_output',
    description:
      'Read the serial output of a running board, optionally waiting wait_ms for more lines. Use when run_simulation returned little or no output.',
    parameters: {
      type: 'object',
      properties: {
        board_id: { type: 'string', description: 'Optional board id; defaults to the active board' },
        wait_ms: { type: 'number', description: 'How long to wait for more output, 0-8000' },
      },
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const board = activeBoard(argString(args, 'board_id'));
      if (!board) return fail('There is no board on the canvas.');
      const requested = Number((args as { wait_ms?: unknown }).wait_ms);
      const wait = Number.isFinite(requested)
        ? Math.min(8000, Math.max(0, requested))
        : 600;
      if (wait > 0) await waitMs(wait);
      const live = boardSerial(board.id);
      return ok(
        JSON.stringify({
          board_id: board.id,
          running: live.running,
          serial_length: live.output.length,
          serial_output: tailText(live.output, 4_000),
        }),
        live.output.length > 0 ? `read ${live.output.length} serial chars` : 'no serial output yet',
      );
    },
  },
  {
    name: 'expect_serial',
    description:
      'Wait for the running board\'s serial output to contain a piece of text (or match a regex), and report whether it appeared. Use this to prove a behaviour the user asked for instead of eyeballing the log.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Text to wait for, e.g. "LED 1" or "temperature:"' },
        timeout_ms: { type: 'number', description: 'How long to wait, 0-8000 (default 3000)' },
        regex: { type: 'boolean', description: 'Treat pattern as a JavaScript regular expression' },
        board_id: { type: 'string', description: 'Optional board id; defaults to the active board' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const board = activeBoard(argString(args, 'board_id'));
      if (!board) return fail('There is no board on the canvas.');
      if (!board.running) {
        return fail('The simulation is not running. Call run_simulation first.');
      }
      const pattern = argString(args, 'pattern');
      if (!pattern) return fail('pattern is required.');
      const asRegex = argBoolean(args, 'regex') === true;
      let matcher: (text: string) => boolean;
      if (asRegex) {
        let regex: RegExp;
        try {
          regex = new RegExp(pattern);
        } catch (err) {
          return fail(`Invalid regular expression: ${err instanceof Error ? err.message : String(err)}`);
        }
        matcher = (text) => regex.test(text);
      } else {
        matcher = (text) => text.includes(pattern);
      }

      const requested = argNumber(args, 'timeout_ms');
      const timeout = requested === null ? 3000 : Math.min(8000, Math.max(0, requested));
      const start = Date.now();
      let output = boardSerial(board.id).output;
      while (!matcher(output) && Date.now() - start < timeout) {
        await waitMs(100);
        output = boardSerial(board.id).output;
      }
      const matched = matcher(output);
      return ok(
        JSON.stringify({
          matched,
          pattern,
          waited_ms: Date.now() - start,
          serial_length: output.length,
          serial_output: tailText(output, 2_000),
        }),
        matched ? `matched "${pattern}"` : `no match for "${pattern}"`,
      );
    },
  },
  {
    name: 'read_pins',
    description:
      'Read the current digital level of board pins during a simulation (for example 13 or A0). Use it to check that a pin actually changed, not just that the sketch compiled.',
    parameters: {
      type: 'object',
      properties: {
        pins: {
          type: 'array',
          items: { type: 'string' },
          description: 'Pin labels such as "13" or "A0"',
        },
        board_id: { type: 'string', description: 'Optional board id; defaults to the active board' },
      },
      required: ['pins'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const board = activeBoard(argString(args, 'board_id'));
      if (!board) return fail('There is no board on the canvas.');
      const raw = (args as { pins?: unknown }).pins;
      if (!Array.isArray(raw) || raw.length === 0) {
        return fail('pins is required, for example ["13", "A0"].');
      }
      if (raw.length > 32) return fail('Read at most 32 pins at once.');
      const manager = getBoardPinManager(board.id);
      const pins: Array<Record<string, unknown>> = [];
      const invalid: string[] = [];
      for (const value of raw) {
        const label = String(value).trim();
        const number = pinNameToArduinoPin(label, board.boardKind as BoardKind);
        if (number < 0) {
          invalid.push(label);
          continue;
        }
        const driven = manager?.peekPinState(number);
        pins.push({
          pin: label,
          number,
          state: manager?.getPinState(number) ? 'HIGH' : 'LOW',
          driven: driven !== undefined,
        });
      }
      return ok(
        JSON.stringify({ board_id: board.id, running: board.running, pins, invalid }),
        pins.length > 0
          ? `read ${pins.length} pin${pins.length === 1 ? '' : 's'}`
          : 'no pins could be resolved',
      );
    },
  },
  {
    name: 'set_simulation_speed',
    description:
      'Set the local simulation playback speed (0.1x–10x). Use it to compress a long phase sequence before asserting it; reset to 1 afterwards.',
    parameters: {
      type: 'object',
      properties: {
        speed: { type: 'number', description: '0.1 to 10' },
      },
      required: ['speed'],
      additionalProperties: false,
    },
    async run(args) {
      const requested = argNumber(args, 'speed');
      if (requested === null) return fail('speed is required.');
      const speed = Math.max(0.1, Math.min(10, requested));
      const state = useSimulatorStore.getState();
      state.setSimulationSpeed(speed);
      const applied = state.boards
        .filter((board) => board.running)
        .map((board) => board.id);
      return ok(
        JSON.stringify({ speed, applied_to: applied, local_only: true }),
        `speed ${speed}x`,
      );
    },
  },
  {
    name: 'capture_serial',
    description:
      'Collect every serial line the board prints during a window. Use it to read an ordered phase log that a single expect_serial cannot prove.',
    parameters: {
      type: 'object',
      properties: {
        duration_ms: { type: 'number', description: 'Window length, 0-8000' },
        board_id: { type: 'string', description: 'Optional board id' },
      },
      additionalProperties: false,
    },
    async run(args) {
      const board = activeBoard(argString(args, 'board_id'));
      if (!board) return fail('There is no board on the canvas.');
      const requested = argNumber(args, 'duration_ms');
      const duration = requested === null ? 0 : Math.min(8000, Math.max(0, requested));
      if (duration > 0) await waitMs(duration);
      const live = boardSerial(board.id);
      const lines = live.output.split(/\r?\n/).filter((line) => line.trim().length > 0);
      return ok(
        JSON.stringify({
          board_id: board.id,
          running: live.running,
          chars: live.output.length,
          lines,
        }),
        `captured ${lines.length} serial lines`,
      );
    },
  },
  {
    name: 'expect_sequence',
    description:
      'Wait until the running board\'s serial output contains several patterns in order (e.g. RED, RED-YELLOW, GREEN). Use it instead of one substring to prove a phase sequence.',
    parameters: {
      type: 'object',
      properties: {
        patterns: {
          type: 'array',
          items: { type: 'string' },
          description: 'Patterns to match in this order',
        },
        timeout_ms: { type: 'number', description: 'How long to wait, 0-8000 (default 4000)' },
        regex: { type: 'boolean', description: 'Treat each pattern as a JavaScript regular expression' },
        board_id: { type: 'string', description: 'Optional board id' },
      },
      required: ['patterns'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const board = activeBoard(argString(args, 'board_id'));
      if (!board) return fail('There is no board on the canvas.');
      if (!board.running) {
        return fail('The simulation is not running. Call run_simulation first.');
      }
      const raw = (args as { patterns?: unknown }).patterns;
      if (!Array.isArray(raw) || raw.length === 0) {
        return fail('patterns must contain at least one string.');
      }
      const patterns = raw.map((pattern) => String(pattern));
      const asRegex = argBoolean(args, 'regex') === true;
      let matchers: RegExp[] | null = null;
      if (asRegex) {
        try {
          matchers = patterns.map((pattern) => new RegExp(pattern, 'g'));
        } catch (error) {
          return fail(
            `Invalid regular expression: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
      const ordered = (text: string): boolean => {
        let from = 0;
        for (let index = 0; index < patterns.length; index += 1) {
          if (matchers) {
            const regex = new RegExp(matchers[index]!.source, 'g');
            regex.lastIndex = from;
            const match = regex.exec(text);
            if (!match) return false;
            from = match.index + match[0].length;
          } else {
            const found = text.indexOf(patterns[index]!, from);
            if (found < 0) return false;
            from = found + patterns[index]!.length;
          }
        }
        return true;
      };

      const requested = argNumber(args, 'timeout_ms');
      const timeout = requested === null ? 4000 : Math.min(8000, Math.max(0, requested));
      const start = Date.now();
      let output = boardSerial(board.id).output;
      while (!ordered(output) && Date.now() - start < timeout) {
        await waitMs(100);
        output = boardSerial(board.id).output;
      }
      const matched = ordered(output);
      return ok(
        JSON.stringify({
          matched,
          patterns,
          waited_ms: Date.now() - start,
          serial_output: tailText(output, 2_000),
        }),
        matched ? `matched ${patterns.length} patterns in order` : 'sequence not found',
      );
    },
  },
  {
    name: 'capture_pins',
    description:
      'Sample digital pin levels over a window during a run. Use it to prove a phase at the wire, not only in the firmware log.',
    parameters: {
      type: 'object',
      properties: {
        pins: {
          type: 'array',
          items: { type: 'string' },
          description: 'Pin labels such as "13" or "A0" (at most 32)',
        },
        duration_ms: { type: 'number', description: 'Window length, 0-8000' },
        interval_ms: { type: 'number', description: 'Sample interval (default 100, min 20)' },
        board_id: { type: 'string', description: 'Optional board id' },
      },
      required: ['pins'],
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const board = activeBoard(argString(args, 'board_id'));
      if (!board) return fail('There is no board on the canvas.');
      const raw = (args as { pins?: unknown }).pins;
      if (!Array.isArray(raw) || raw.length === 0) {
        return fail('pins is required, for example ["13", "A0"].');
      }
      if (raw.length > 32) return fail('Capture at most 32 pins at once.');
      const manager = getBoardPinManager(board.id);
      const labels = raw.map((pin) => String(pin).trim());
      const requested = argNumber(args, 'duration_ms');
      const duration = requested === null ? 1000 : Math.min(8000, Math.max(0, requested));
      const interval = Math.min(
        1000,
        Math.max(20, argNumber(args, 'interval_ms') ?? 100),
      );
      const start = Date.now();
      const samples: Array<{ t_ms: number; pins: Record<string, string> }> = [];
      for (;;) {
        const levels: Record<string, string> = {};
        for (const label of labels) {
          const number = pinNameToArduinoPin(label, board.boardKind as BoardKind);
          levels[label] =
            number >= 0 && manager?.getPinState(number) ? 'HIGH' : 'LOW';
        }
        samples.push({ t_ms: Date.now() - start, pins: levels });
        const elapsed = Date.now() - start;
        if (elapsed >= duration || samples.length >= 200) break;
        await waitMs(Math.min(interval, Math.max(0, duration - elapsed)));
      }
      return ok(
        JSON.stringify({ board_id: board.id, running: board.running, samples }),
        `captured ${samples.length} samples`,
      );
    },
  },
  {
    name: 'stop_simulation',
    description: 'Stop the running simulation (one board, or every running board).',
    parameters: {
      type: 'object',
      properties: {
        board_id: { type: 'string', description: 'Optional board id; default stops every board' },
      },
      additionalProperties: false,
    },
    async run(args, _ctx) {
      const state = useSimulatorStore.getState();
      const requested = argString(args, 'board_id');
      const targets = requested
        ? state.boards.filter((board) => board.id === requested)
        : state.boards.filter((board) => board.running);
      for (const board of targets) state.stopBoard(board.id);
      return ok(
        JSON.stringify({ stopped: targets.map((board) => board.id) }),
        targets.length > 0 ? `stopped ${targets.length} board(s)` : 'nothing was running',
      );
    },
  },
];
