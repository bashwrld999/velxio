/**
 * Circuit and compile tools for the AI panel.
 *
 * These run in the browser so they can reuse the canvas's own geometry:
 * `pinInfo` from the rendered elements, `boardPinPosition` for boards, and the
 * same auto-router a human-drawn wire uses. Edits go through the simulator
 * store, which the circuit bridge syncs into the shared document.
 */

import { createComponentFromMetadata } from '../../components/DynamicComponent';
import { ComponentRegistry } from '../../services/ComponentRegistry';
import { compileCode } from '../../services/compilation';
import { useSimulatorStore } from '../../store/useSimulatorStore';
import type { ComponentMetadata } from '../../types/component-metadata';
import type { BoardInstance } from '../../types/board';
import { fqbnForLanguage } from '../../types/board';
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
import {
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

function truncate(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit)}\n… (truncated)` : value;
}

function componentLabel(component: { metadataId: string }): string {
  return ComponentRegistry.getInstance().getById(component.metadataId)?.name ?? component.metadataId;
}

function nextFreeSpot(): { x: number; y: number } {
  const state = useSimulatorStore.getState();
  const boards = state.boards;
  const anchor = boards.length
    ? boardBox(boards.find((board) => board.id === state.activeBoardId) ?? boards[0])
    : { left: 0, top: 0, w: 0, h: 0 };
  const x = Math.round(anchor.left + anchor.w + 40);
  let y = Math.round(anchor.top);
  for (let step = 0; step < 40; step++) {
    const taken = state.components.some(
      (component) => Math.abs(component.x - x) < 60 && Math.abs(component.y - y) < 60,
    );
    if (!taken) return { x, y };
    y += 80;
  }
  return { x, y };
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
      'Find component types by name, tag, or description. Returns metadata ids usable with add_component.',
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
        .map((component) => ({
          id: component.id,
          name: component.name,
          category: component.category,
          pinCount: component.pinCount,
        }));
      return ok(
        JSON.stringify({ components: results }),
        `found ${results.length} components`,
      );
    },
  },
  {
    name: 'add_component',
    description:
      'Add a component to the canvas by metadata id (use search_components first). Optional x/y and properties.',
    parameters: {
      type: 'object',
      properties: {
        metadata_id: { type: 'string', description: 'Component metadata id, e.g. led' },
        x: { type: 'number' },
        y: { type: 'number' },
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
      const spot = nextFreeSpot();
      const x = argNumber(args, 'x') ?? spot.x;
      const y = argNumber(args, 'y') ?? spot.y;
      const created = createComponentFromMetadata(metadata, x, y);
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
      const start = endpointFor(fromComponent, fromPin);
      if (!start) {
        return fail(
          `Could not resolve ${fromComponent}:${fromPin}. Known ids: ${knownIds()}. Check the pin name with read_circuit.`,
        );
      }
      const end = endpointFor(toComponent, toPin);
      if (!end) {
        return fail(
          `Could not resolve ${toComponent}:${toPin}. Known ids: ${knownIds()}. Check the pin name with read_circuit.`,
        );
      }

      const startPoint = { x: start.x, y: start.y };
      const endPoint = { x: end.x, y: end.y };
      const routed = routeAroundObstacles(
        startPoint,
        endPoint,
        collectComponentObstacles(state.components, [start.componentId, end.componentId]),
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
      return ok(
        JSON.stringify({ wire_id: wire.id, from: `${fromComponent}:${fromPin}`, to: `${toComponent}:${toPin}` }),
        `connected ${fromPin} → ${toPin}`,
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
      if (!board) return fail('There is no board on the canvas.');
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
