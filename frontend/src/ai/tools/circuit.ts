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
import { useSimulatorStore } from '../../store/useSimulatorStore';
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
import { boardBox, boardPinPosition } from '../../utils/boardGeometry';
import { calculatePinPosition } from '../../utils/pinPositionCalculator';
import { readPinInfo } from '../../utils/readPinInfo';
import {
  collectComponentObstacles,
  collectWireSegments,
  routeAroundObstacles,
} from '../../utils/wireAutoRoute';
import { autoWireColor, normalizeWireWaypoints, previewElbow } from '../../utils/wireUtils';
import { isBreadboard } from '../../utils/breadboardNets';
import {
  computeTidyLayout,
  findFreeCell,
  orderByConnectivity,
  unionBoxes,
  type Box,
} from './layout';
import {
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

function truncate(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit)}\n… (truncated)` : value;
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

function nextBoardSpot(): { x: number; y: number } {
  const state = useSimulatorStore.getState();
  if (state.boards.length === 0) return { x: 40, y: 40 };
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
  const spot = nextBoardSpot();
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

/** First free cell outside every board and part, sized for the new part. */
function nextFreeSpot(size = { w: 120, h: 120 }): { x: number; y: number } {
  const state = useSimulatorStore.getState();
  const boards = state.boards.map((board) => boardBox(board));
  const parts = state.components.map((component) => measureComponentBox(component));
  const area = unionBoxes(boards);
  const start = area
    ? { x: Math.round(area.left + area.w + 32), y: Math.round(area.top) }
    : { x: 40, y: 40 };
  return findFreeCell([...boards, ...parts], size, start);
}

function endpointFor(componentId: string, pinName: string): WireEndpoint | null {
  const state = useSimulatorStore.getState();
  const board = state.boards.find((item) => item.id === componentId);
  if (board) {
    const position = boardPinPosition(board, pinName);
    return position ? { componentId, pinName, ...position } : null;
  }
  const component = state.components.find((item) => item.id === componentId);
  if (!component) return null;
  const rotation = Number(component.properties?.rotation) || 0;
  const position = calculatePinPosition(
    componentId,
    pinName,
    component.x + 6,
    component.y + 6,
    rotation,
  );
  return position ? { componentId, pinName, ...position } : null;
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
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, _ctx) {
      const state = useSimulatorStore.getState();
      const boards = state.boards.map((board) => ({
        id: board.id,
        boardKind: board.boardKind,
        x: board.x,
        y: board.y,
        rotation: board.rotation ?? 0,
        pins: pinsFor(board.id),
      }));
      const components = state.components.map((component) => ({
        id: component.id,
        metadataId: component.metadataId,
        x: component.x,
        y: component.y,
        properties: component.properties,
        pins: pinsFor(component.id),
      }));
      const wires = state.wires.map((wire) => ({
        id: wire.id,
        start: { componentId: wire.start.componentId, pinName: wire.start.pinName },
        end: { componentId: wire.end.componentId, pinName: wire.end.pinName },
        color: wire.color,
      }));
      return ok(
        JSON.stringify({ boards, components, wires }),
        `read ${components.length} parts and ${wires.length} wires`,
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
      'Add a part (LED, resistor, sensor, display) by metadata id. The canvas places it in a free spot beside the board. Boards are added with add_board.',
    parameters: {
      type: 'object',
      properties: {
        metadata_id: { type: 'string', description: 'Component metadata id, e.g. led' },
        properties: { type: 'object', description: 'Authored properties, e.g. {"color":"red"}' },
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
        const spot = nextBoardSpot();
        const id = useSimulatorStore.getState().addBoard(kind, spot.x, spot.y);
        return ok(
          JSON.stringify({ id, board_kind: kind, added_as: 'board' }),
          `added ${metadata.name} board`,
        );
      }
      // Displays are wider than small parts; leave room for them. The tidy
      // pass re-measures everything at the end of the turn anyway.
      const size =
        metadata.category === 'displays' ? { w: 220, h: 140 } : { w: 120, h: 120 };
      const spot = nextFreeSpot(size);
      const created = createComponentFromMetadata(metadata, spot.x, spot.y);
      const extra = (args as { properties?: Record<string, unknown> }).properties;
      if (extra && typeof extra === 'object') {
        created.properties = { ...created.properties, ...extra };
      }
      useSimulatorStore.getState().recordAddComponent(created as never);
      return ok(
        JSON.stringify({
          id: created.id,
          metadataId: created.metadataId,
          x: created.x,
          y: created.y,
        }),
        `added ${metadata.name}`,
      );
    },
  },
  {
    name: 'tidy_circuit',
    description:
      'Arrange every part in a neat grid beside the board and re-route all auto-created wires. Moves all parts, including manually placed ones. Use when the user asks to tidy or arrange the circuit.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async run(_args, _ctx) {
      const stopped = stoppedOrError();
      if (stopped) return stopped;
      const state = useSimulatorStore.getState();
      const seated = new Set<string>();
      for (const wire of state.wires) {
        if (!wire.bb) continue;
        seated.add(wire.start.componentId);
        seated.add(wire.end.componentId);
      }
      const movable = state.components.filter(
        (component) => !isBreadboard(component.metadataId) && !seated.has(component.id),
      );
      if (movable.length === 0) {
        return ok(JSON.stringify({ moved: 0 }), 'nothing to tidy');
      }
      const area = unionBoxes(state.boards.map((board) => boardBox(board)));
      const ordered = orderByConnectivity(
        movable,
        state.boards.map((board) => board.id),
        state.wires,
      );
      // Anchor the row on the signal pin, not the board's top edge, so the
      // board → first part wire runs straight across instead of dropping.
      const boardIds = new Set(state.boards.map((board) => board.id));
      let anchorY: number | undefined;
      for (const wire of state.wires) {
        const boardEnd = boardIds.has(wire.start.componentId)
          ? wire.start
          : boardIds.has(wire.end.componentId)
            ? wire.end
            : null;
        if (!boardEnd || boardEnd.pinName.startsWith('GND')) continue;
        anchorY =
          anchorY === undefined ? boardEnd.y : Math.min(anchorY, boardEnd.y);
      }
      const positions = computeTidyLayout(
        ordered.map((component) => {
          const box = measureComponentBox(component);
          return { id: component.id, w: box.w, h: box.h };
        }),
        area,
        anchorY,
      );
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
      let start = endpointFor(fromComponent, fromPin);
      if (!start) {
        return fail(
          `Could not resolve ${fromComponent}:${fromPin}. Known ids: ${knownIds()}. Check the pin name with read_circuit.`,
        );
      }
      let end = endpointFor(toComponent, toPin);
      if (!end) {
        return fail(
          `Could not resolve ${toComponent}:${toPin}. Known ids: ${knownIds()}. Check the pin name with read_circuit.`,
        );
      }
      const startBoard = state.boards.find((board) => board.id === start.componentId);
      if (startBoard) start = nearestGroundPin(startBoard, start, end);
      const endBoard = state.boards.find((board) => board.id === end.componentId);
      if (endBoard) end = nearestGroundPin(endBoard, end, start);

      const startPoint = { x: start.x, y: start.y };
      const endPoint = { x: end.x, y: end.y };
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
            start.componentId,
            end.componentId,
          ]),
        ],
        collectWireSegments(state.wires),
      );
      const elbow = previewElbow(startPoint, endPoint.x, endPoint.y);
      const wire: Wire = {
        id: `wire_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        start,
        end,
        waypoints: normalizeWireWaypoints(
          startPoint,
          routed ?? (elbow ? [elbow] : []),
          endPoint,
        ),
        color: argString(args, 'color') || autoWireColor(end.pinName),
        autoRouted: true,
      };
      state.addWire(wire);
      state.recalculateAllWirePositions();
      return ok(
        JSON.stringify({
          wire_id: wire.id,
          from: `${fromComponent}:${start.pinName}`,
          to: `${toComponent}:${end.pinName}`,
        }),
        `connected ${start.pinName} → ${end.pinName}`,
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
    name: 'compile',
    description:
      'Compile the project for its board and return the toolchain output. Call after editing code.',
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
      const fqbn = fqbnForLanguage(board.boardKind, board.languageMode);
      if (!fqbn) return fail(`No compiler is available for ${board.boardKind}.`);

      const result = await compileCode(
        collectSketchFilesForBoard(board),
        fqbn,
        null,
        undefined,
        compileOptionsForBoard(board, { initiatedBy: 'agent' }),
      );
      const payload = {
        success: result.success,
        stdout: truncate(result.stdout ?? '', 4_000),
        stderr: truncate(result.stderr ?? '', 4_000),
      };
      return ok(
        JSON.stringify(payload),
        result.success ? 'compiled successfully' : 'compile failed',
      );
    },
  },
];
