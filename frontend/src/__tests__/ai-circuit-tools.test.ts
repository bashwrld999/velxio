import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

const state = {
  activeBoardId: 'uno',
  running: false,
  boards: [
    {
      id: 'uno',
      boardKind: 'arduino-uno',
      x: 0,
      y: 0,
      rotation: 0,
      activeFileGroupId: 'g1',
      languageMode: 'arduino',
      compiledProgram: null as string | null,
      running: false,
      serialOutput: '',
    },
  ],
  pinStates: {} as Record<number, boolean>,
  components: [] as Array<Record<string, unknown>>,
  wires: [] as Array<Record<string, unknown>>,
  addBoard: vi.fn(() => 'uno2'),
  addWire: vi.fn(),
  recordAddComponent: vi.fn(),
  recordRemoveComponent: vi.fn(),
  updateComponent: vi.fn(),
  removeWire: vi.fn(),
  pushCommand: vi.fn(),
  recalculateAllWirePositions: vi.fn(),
  compileBoardProgram: vi.fn(),
  startBoard: vi.fn(),
  stopBoard: vi.fn(),
};

vi.mock('../store/useSimulatorStore', () => ({
  useSimulatorStore: {
    getState: () => state,
    setState: (updater: unknown) => {
      const patch =
        typeof updater === 'function'
          ? (updater as (current: typeof state) => Partial<typeof state>)(state)
          : updater;
      Object.assign(state, patch);
    },
  },
  getBoardPinManager: () => ({
    getPinState: (pin: number) => Boolean(state.pinStates[pin]),
    peekPinState: (pin: number) => state.pinStates[pin],
  }),
}));

vi.mock('../utils/pinPositionCalculator', () => ({
  calculatePinPosition: vi.fn(() => ({ x: 10, y: 20 })),
}));

vi.mock('../utils/boardGeometry', () => ({
  boardPinPosition: vi.fn(() => ({ x: 5, y: 6 })),
  boardBox: vi.fn(() => ({ left: 0, top: 0, w: 120, h: 80 })),
  boardSize: vi.fn(() => ({ w: 120, h: 80 })),
  normalizeRotation: vi.fn((value: number) => Number(value) || 0),
  normalizeScale: vi.fn(() => 1),
}));

vi.mock('../components/DynamicComponent', () => {
  let counter = 0;
  return {
    createComponentFromMetadata: vi.fn((meta: { id: string }, x: number, y: number) => ({
      id: `${meta.id}_${++counter}`,
      metadataId: meta.id,
      x,
      y,
      properties: {},
    })),
  };
});

vi.mock('../services/ComponentRegistry', () => ({
  ComponentRegistry: {
    getInstance: () => ({
      getById: (id: string) => {
        if (id === 'led') {
          return { id: 'led', name: 'LED', category: 'output', defaultValues: {}, pinCount: 2 };
        }
        if (id === 'resistor') {
          return {
            id: 'resistor',
            name: 'Resistor',
            category: 'passive',
            defaultValues: {},
            pinCount: 2,
          };
        }
        if (id === 'arduino-uno') {
          return {
            id: 'arduino-uno',
            name: 'Arduino Uno',
            category: 'boards',
            defaultValues: {},
            pinCount: 0,
          };
        }
        return undefined;
      },
      search: () => [{ id: 'led', name: 'LED' }],
    }),
  },
}));

vi.mock('../services/compilation', () => ({
  compileCode: vi.fn(async () => ({ success: true, stdout: 'ok', stderr: '' })),
}));

vi.mock('../utils/boardCompile', () => ({
  collectSketchFilesForBoard: () => [{ name: 'sketch.ino', content: 'void setup(){}' }],
  compileOptionsForBoard: () => ({ initiatedBy: 'agent' }),
}));

vi.mock('../utils/wireAutoRoute', () => ({
  routeAroundObstacles: vi.fn(() => [{ x: 2, y: 3 }]),
  collectComponentObstacles: vi.fn(() => []),
  collectWireSegments: vi.fn(() => []),
}));

vi.mock('../utils/wireUtils', () => ({
  autoWireColor: vi.fn(() => '#00ff00'),
  normalizeWireWaypoints: vi.fn(() => []),
  previewElbow: vi.fn(() => ({ x: 5, y: 6 })),
}));

vi.mock('../simulation/verify/verifyFromStore', () => ({
  verifyCircuitFromStore: vi.fn(async () => null),
}));

import { boardPinPosition } from '../utils/boardGeometry';
import { calculatePinPosition } from '../utils/pinPositionCalculator';
import { compileCode } from '../services/compilation';
import { verifyCircuitFromStore } from '../simulation/verify/verifyFromStore';
import { circuitTools } from '../ai/tools/circuit';

const run = (name: string, args: unknown) =>
  circuitTools.find((tool) => tool.name === name)!.run(args, {
    doc: new Y.Doc(),
    groupId: 'g1',
    projectId: 'p1',
  });

beforeEach(() => {
  state.addBoard.mockClear();
  state.addWire.mockClear();
  state.pushCommand.mockClear();
  state.recalculateAllWirePositions.mockClear();
  state.recordAddComponent.mockClear();
  state.recordRemoveComponent.mockClear();
  state.updateComponent.mockClear();
  state.removeWire.mockClear();
  state.compileBoardProgram.mockClear();
  state.startBoard.mockClear();
  state.stopBoard.mockClear();
  state.boards = [
    {
      id: 'uno',
      boardKind: 'arduino-uno',
      x: 0,
      y: 0,
      rotation: 0,
      activeFileGroupId: 'g1',
      languageMode: 'arduino',
      compiledProgram: null,
      running: false,
      serialOutput: '',
    },
  ];
  state.components = [];
  state.wires = [];
  state.running = false;
  state.pinStates = {};
  vi.mocked(boardPinPosition).mockReturnValue({ x: 5, y: 6 });
});

describe('circuit tools', () => {
  it('reads the circuit', async () => {
    const result = await run('read_circuit', {});
    expect(result.ok && result.content).toContain('uno');
  });

  it('filters and paginates a large circuit', async () => {
    state.components = [
      { id: 'led1', metadataId: 'led', x: 0, y: 0, properties: { slot: 'vehicle-n' } },
      { id: 'led2', metadataId: 'led', x: 0, y: 0, properties: { slot: 'vehicle-n' } },
      { id: 'r1', metadataId: 'resistor', x: 0, y: 0, properties: { slot: 'vehicle-n' } },
    ];
    const result = await run('read_circuit', { type: 'led', limit: 1 });
    const data = JSON.parse(result.ok ? result.content : '{}');
    expect(data.total).toBe(2);
    expect(data.shown).toBe(1);
    expect(data.components[0].metadataId).toBe('led');
  });

  it('adds a component from metadata', async () => {
    const result = await run('add_component', {
      metadata_id: 'led',
      properties: { color: 'red' },
    });
    expect(result.ok).toBe(true);
    expect(state.recordAddComponent).toHaveBeenCalledWith(
      expect.objectContaining({
        metadataId: 'led',
        properties: { color: 'red' },
        x: 152,
        y: 0,
      }),
    );
  });

  it('refuses circuit edits while the simulation runs', async () => {
    state.running = true;
    const result = await run('add_component', { metadata_id: 'led' });
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain('Stop');
    expect(state.recordAddComponent).not.toHaveBeenCalled();
  });

  it('tidies every part beside the board and re-routes wires', async () => {
    state.components = [
      { id: 'led_1', metadataId: 'led', x: 0, y: 0, properties: {} },
      { id: 'res_1', metadataId: 'resistor', x: 0, y: 0, properties: {} },
    ];
    const result = await run('tidy_circuit', {});
    expect(result.ok).toBe(true);
    expect(state.components.every((component) => Number(component.x) > 120)).toBe(true);
    expect(state.recalculateAllWirePositions).toHaveBeenCalled();
    expect(state.pushCommand).toHaveBeenCalledWith(
      expect.objectContaining({ description: 'Tidy circuit' }),
      { applyNow: false },
    );
  });

  it('builds and wires many parts in one atomic edit', async () => {
    const result = await run('build_circuit', {
      components: [
        { ref: 'r1', metadata_id: 'resistor', properties: { value: '220' } },
        { ref: 'led1', metadata_id: 'led' },
      ],
      wires: [
        { from: 'uno', from_pin: '8', to: 'r1', to_pin: '1' },
        { from: 'r1', from_pin: '2', to: 'led1', to_pin: 'A' },
        { from: 'led1', from_pin: 'C', to: 'uno', to_pin: 'GND.1' },
      ],
    });
    expect(result.ok).toBe(true);
    const built = JSON.parse(result.ok ? result.content : '{}');
    expect(built.components).toHaveLength(2);
    expect(built.wires).toBe(3);
    expect(built.unwired).toEqual([]);
    expect(state.components).toHaveLength(2);
    expect(state.wires).toHaveLength(3);
    expect(state.pushCommand).toHaveBeenCalledTimes(1);
    expect(state.pushCommand).toHaveBeenCalledWith(
      expect.objectContaining({ description: 'Build 2-part circuit' }),
      { applyNow: false },
    );
  });

  it('places slot-assigned parts in their slot', async () => {
    const result = await run('build_circuit', {
      components: [
        { ref: 'l1', metadata_id: 'led', slot: 'vehicle-n' },
        { ref: 'l2', metadata_id: 'led', slot: 'vehicle-n' },
        { ref: 'l3', metadata_id: 'led' },
      ],
    });
    expect(result.ok).toBe(true);
    const [a, b] = state.components as Array<{
      x: number;
      y: number;
      properties: Record<string, unknown>;
    }>;
    expect(a.x).toBe(720);
    expect(a.y).toBe(120);
    expect(b.y).toBeGreaterThan(a.y);
    expect(a.properties.slot).toBe('vehicle-n');

    const read = await run('read_circuit', { slot: 'vehicle-n' });
    const data = JSON.parse(read.ok ? read.content : '{}');
    expect(data.total).toBe(2);
  });

  it('stores a slot on a single add so the summary can group it', async () => {
    const result = await run('add_component', {
      metadata_id: 'led',
      slot: 'vehicle-n',
    });
    expect(result.ok).toBe(true);
    expect(state.recordAddComponent).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: expect.objectContaining({ slot: 'vehicle-n' }),
      }),
    );
  });

  it('reports new parts that were not wired', async () => {
    const result = await run('build_circuit', {
      components: [
        { ref: 'r1', metadata_id: 'resistor' },
        { ref: 'led1', metadata_id: 'led' },
      ],
      wires: [{ from: 'uno', from_pin: '8', to: 'r1', to_pin: '1' }],
    });
    expect(result.ok).toBe(true);
    const built = JSON.parse(result.ok ? result.content : '{}');
    expect(built.unwired).toEqual(['led1']);
  });

  it('lays out parallel chains as separate columns', async () => {
    state.components = [
      { id: 'r1', metadataId: 'resistor', x: 0, y: 0, properties: {} },
      { id: 'l1', metadataId: 'led', x: 0, y: 0, properties: {} },
      { id: 'r2', metadataId: 'resistor', x: 0, y: 0, properties: {} },
      { id: 'l2', metadataId: 'led', x: 0, y: 0, properties: {} },
    ];
    const end = (componentId: string, pinName: string) => ({
      componentId,
      pinName,
      x: 10,
      y: 20,
    });
    state.wires = [
      { id: 'w1', start: end('uno', '8'), end: end('r1', '1'), waypoints: [], color: '#22c55e' },
      { id: 'w2', start: end('r1', '2'), end: end('l1', 'A'), waypoints: [], color: '#22c55e' },
      { id: 'w3', start: end('l1', 'C'), end: end('uno', 'GND.1'), waypoints: [], color: '#000000' },
      { id: 'w4', start: end('uno', '9'), end: end('r2', '1'), waypoints: [], color: '#22c55e' },
      { id: 'w5', start: end('r2', '2'), end: end('l2', 'A'), waypoints: [], color: '#22c55e' },
      { id: 'w6', start: end('l2', 'C'), end: end('uno', 'GND.1'), waypoints: [], color: '#000000' },
    ];
    const result = await run('tidy_circuit', {});
    expect(result.ok).toBe(true);
    const byId = new Map(
      state.components.map((component) => [String(component.id), component]),
    );
    const r1 = byId.get('r1')!;
    const l1 = byId.get('l1')!;
    const r2 = byId.get('r2')!;
    // One column per chain: the resistor and LED share an x, stacked 30 apart.
    expect(r1.x).toBe(l1.x);
    expect(Number(l1.y) - Number(r1.y)).toBe(30);
    // The second GPIO gets the next column, clear of the first.
    expect(Number(r2.x) - Number(r1.x)).toBeGreaterThan(100);
  });

  it('audits a fully wired chain as complete', async () => {
    state.components = [
      { id: 'r1', metadataId: 'resistor', x: 0, y: 0, properties: {} },
      { id: 'l1', metadataId: 'led', x: 0, y: 0, properties: {} },
    ];
    const end = (componentId: string, pinName: string) => ({
      componentId,
      pinName,
      x: 10,
      y: 20,
    });
    state.wires = [
      { id: 'w1', start: end('uno', '8'), end: end('r1', '1'), waypoints: [], color: '#22c55e' },
      { id: 'w2', start: end('r1', '2'), end: end('l1', 'A'), waypoints: [], color: '#22c55e' },
      { id: 'w3', start: end('l1', 'C'), end: end('uno', 'GND.1'), waypoints: [], color: '#000000' },
    ];
    const result = await run('check_wiring', {});
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.ok ? result.content : '{}').complete).toBe(true);
  });

  it('reports a part with only one terminal wired', async () => {
    state.components = [
      { id: 'l1', metadataId: 'led', x: 0, y: 0, properties: {} },
    ];
    state.wires = [
      {
        id: 'w1',
        start: { componentId: 'uno', pinName: '8', x: 5, y: 6 },
        end: { componentId: 'l1', pinName: 'A', x: 10, y: 20 },
        waypoints: [],
        color: '#22c55e',
      },
    ];
    const result = await run('check_wiring', {});
    expect(result.ok).toBe(true);
    const report = JSON.parse(result.ok ? result.content : '{}');
    expect(report.complete).toBe(false);
    expect(report.incomplete_components[0].component_id).toBe('l1');
  });

  it('refuses to compile an unwired circuit', async () => {
    state.components = [
      { id: 'l1', metadataId: 'led', x: 0, y: 0, properties: {} },
    ];
    state.wires = [];
    const result = await run('compile', {});
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain('not fully wired');
    expect((result as { error: string }).error).toContain('check_wiring');
    expect(compileCode).not.toHaveBeenCalled();
  });

  it('refuses a board with signal wires but no ground', async () => {
    state.components = [
      { id: 'r1', metadataId: 'resistor', x: 0, y: 0, properties: {} },
    ];
    const end = (componentId: string, pinName: string) => ({
      componentId,
      pinName,
      x: 10,
      y: 20,
    });
    state.wires = [
      { id: 'w1', start: end('uno', '8'), end: end('r1', '1'), waypoints: [], color: '#22c55e' },
      { id: 'w2', start: end('r1', '2'), end: end('uno', '9'), waypoints: [], color: '#22c55e' },
    ];
    const result = await run('check_wiring', {});
    const report = JSON.parse(result.ok ? result.content : '{}');
    expect(report.complete).toBe(false);
    expect(report.boards_without_ground).toContain('uno');
  });

  it('resolves natural pin names like anode and cathode', async () => {
    class FakeElement {}
    const fake = {
      pinInfo: [
        { name: 'A', description: 'Anode' },
        { name: 'C', description: 'Cathode' },
      ],
      closest: () => null,
      offsetWidth: 0,
      offsetHeight: 0,
    };
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('document', {
      getElementById: (id: string) => (id === 'led_1' ? fake : null),
    });
    try {
      state.components = [
        { id: 'led_1', metadataId: 'led', x: 30, y: 40, properties: {} },
      ];
      const result = await run('connect_pins', {
        from_component: 'uno',
        from_pin: '8',
        to_component: 'led_1',
        to_pin: 'anode',
      });
      expect(result.ok).toBe(true);
      expect(state.addWire).toHaveBeenCalledWith(
        expect.objectContaining({
          end: expect.objectContaining({ componentId: 'led_1', pinName: 'A' }),
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('lists a part\'s available pins when a pin cannot be resolved', async () => {
    class FakeElement {}
    const fake = {
      pinInfo: [
        { name: 'A', description: 'Anode' },
        { name: 'C', description: 'Cathode' },
      ],
      closest: () => null,
      offsetWidth: 0,
      offsetHeight: 0,
    };
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('document', {
      getElementById: (id: string) => (id === 'led_1' ? fake : null),
    });
    vi.mocked(calculatePinPosition).mockReturnValueOnce(null);
    try {
      state.components = [
        { id: 'led_1', metadataId: 'led', x: 30, y: 40, properties: {} },
      ];
      const result = await run('connect_pins', {
        from_component: 'uno',
        from_pin: '8',
        to_component: 'led_1',
        to_pin: 'zzz',
      });
      expect(result.ok).toBe(false);
      expect((result as { error: string }).error).toContain('Available pins: A, C');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reports electrical errors from the verifier', async () => {
    vi.mocked(verifyCircuitFromStore).mockResolvedValueOnce({
      errors: [
        {
          severity: 'error',
          code: 'led-overcurrent',
          componentId: 'led_1',
          message: 'LED led_1 is carrying 45 mA — above the 20 mA maximum.',
        },
      ],
      warnings: [],
      componentsChecked: 2,
    });
    const result = await run('verify_circuit', {});
    expect(result.ok).toBe(true);
    const report = JSON.parse(result.ok ? result.content : '{}');
    expect(report.available).toBe(true);
    expect(report.errors[0].code).toBe('led-overcurrent');
    expect(verifyCircuitFromStore).toHaveBeenCalled();
  });

  it('treats an unanalysable canvas as nothing to verify', async () => {
    vi.mocked(verifyCircuitFromStore).mockResolvedValueOnce(null);
    const result = await run('verify_circuit', {});
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.ok ? result.content : '{}').available).toBe(false);
  });

  it('runs compiled firmware and reads serial output', async () => {
    state.boards[0].compiledProgram = 'hex';
    state.boards[0].running = true;
    state.boards[0].serialOutput = 'LED 1 ON\r\nLED 2 ON\r\n';
    const result = await run('run_simulation', { observe_ms: 0 });
    expect(result.ok).toBe(true);
    const payload = JSON.parse(result.ok ? result.content : '{}');
    expect(payload.running).toBe(true);
    expect(payload.serial_output).toContain('LED 1 ON');
    expect(state.startBoard).not.toHaveBeenCalled(); // already running
  });

  it('refuses to run without compiled firmware', async () => {
    const result = await run('run_simulation', { observe_ms: 0 });
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain('Call compile first');
  });

  it('stops running boards', async () => {
    state.boards[0].running = true;
    const result = await run('stop_simulation', {});
    expect(result.ok).toBe(true);
    expect(state.stopBoard).toHaveBeenCalledWith('uno');
  });

  it('adds a real board with add_board', async () => {
    const result = await run('add_board', { board_kind: 'arduino-uno' });
    expect(result.ok).toBe(true);
    expect(state.addBoard).toHaveBeenCalledWith('arduino-uno', expect.any(Number), expect.any(Number));
  });

  it('delegates a board metadata id from add_component to addBoard', async () => {
    const result = await run('add_component', { metadata_id: 'arduino-uno' });
    expect(result.ok).toBe(true);
    expect(state.addBoard).toHaveBeenCalledWith('arduino-uno', expect.any(Number), expect.any(Number));
    expect(state.recordAddComponent).not.toHaveBeenCalled();
  });

  it('tells the model to add a board when compiling without one', async () => {
    state.boards = [];
    const result = await run('compile', {});
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain('add_board');
  });

  it('rejects an unknown component with suggestions', async () => {
    const result = await run('add_component', { metadata_id: 'not-a-part' });
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain('led');
  });

  it('connects two pins with an auto-routed wire', async () => {
    state.components = [
      { id: 'led_1', metadataId: 'led', x: 30, y: 40, properties: {} },
    ];
    const result = await run('connect_pins', {
      from_component: 'uno',
      from_pin: '13',
      to_component: 'led_1',
      to_pin: 'A',
    });
    expect(result.ok).toBe(true);
    expect(state.addWire).toHaveBeenCalledWith(
      expect.objectContaining({
        autoRouted: true,
        start: expect.objectContaining({ componentId: 'uno', pinName: '13', x: 5, y: 6 }),
        end: expect.objectContaining({ componentId: 'led_1', pinName: 'A', x: 10, y: 20 }),
      }),
    );
  });

  it('rejects an unknown pin without adding a wire', async () => {
    state.components = [
      { id: 'led_1', metadataId: 'led', x: 30, y: 40, properties: {} },
    ];
    vi.mocked(boardPinPosition).mockReturnValueOnce(null);
    const result = await run('connect_pins', {
      from_component: 'uno',
      from_pin: 'NOPE',
      to_component: 'led_1',
      to_pin: 'A',
    });
    expect(result.ok).toBe(false);
    expect(state.addWire).not.toHaveBeenCalled();
  });

  it('compiles with the active board language', async () => {
    const result = await run('compile', {});
    expect(result.ok).toBe(true);
    expect(result.ok && result.content).toContain('"success":true');
  });
});

describe('behaviour assertions', () => {
  it('matches serial text while the board runs', async () => {
    state.boards[0].running = true;
    state.boards[0].serialOutput = 'LED 1 ON\r\nLED 2 ON\r\n';
    const result = await run('expect_serial', { pattern: 'LED 2', timeout_ms: 0 });
    expect(result.ok).toBe(true);
    const payload = JSON.parse(result.ok ? result.content : '{}');
    expect(payload.matched).toBe(true);
    expect(payload.serial_output).toContain('LED 2 ON');
  });

  it('reports a missing serial pattern', async () => {
    state.boards[0].running = true;
    state.boards[0].serialOutput = 'LED 1 ON\r\n';
    const result = await run('expect_serial', { pattern: 'LED 9', timeout_ms: 0 });
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.ok ? result.content : '{}').matched).toBe(false);
  });

  it('refuses to assert before the simulation runs', async () => {
    const result = await run('expect_serial', { pattern: 'LED', timeout_ms: 0 });
    expect(result.ok).toBe(false);
    expect((result as { error: string }).error).toContain('run_simulation');
  });

  it('reads resolved digital pin states', async () => {
    state.boards[0].running = true;
    state.pinStates[13] = true;
    const result = await run('read_pins', { pins: ['13', 'A0'] });
    const payload = JSON.parse(result.ok ? result.content : '{}');
    expect(payload.pins[0]).toMatchObject({
      pin: '13',
      number: 13,
      state: 'HIGH',
      driven: true,
    });
    expect(payload.pins[1]).toMatchObject({
      pin: 'A0',
      number: 14,
      state: 'LOW',
      driven: false,
    });
  });
});
