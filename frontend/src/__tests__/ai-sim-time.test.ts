// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

const state = {
  activeBoardId: 'uno',
  running: true,
  boards: [
    {
      id: 'uno',
      boardKind: 'arduino-uno',
      running: true,
      compiledProgram: 'x',
      serialOutput: 't=0 N=GREEN\nt=2000 N=YELLOW\nt=3000 N=RED\n',
    },
  ],
  components: [],
  wires: [],
  pinStates: {},
  simulationSpeed: 1,
  setSimulationSpeed: (speed: number) => {
    state.simulationSpeed = speed;
  },
};

vi.mock('../store/useSimulatorStore', () => ({
  useSimulatorStore: {
    getState: () => state,
    subscribe: () => () => {},
    setState: (patch: unknown) => {
      Object.assign(
        state,
        typeof patch === 'function'
          ? (patch as (s: typeof state) => object)(state)
          : patch,
      );
    },
  },
  getBoardPinManager: () => ({
    getPinState: () => false,
    peekPinState: () => false,
  }),
  getBoardSimulator: () => ({ setSpeed: vi.fn(), getSpeed: () => 1 }),
}));

import { circuitTools } from '../ai/tools/circuit';

const ctx = { doc: new Y.Doc(), groupId: 'g1', projectId: 'p1' };
const tool = (name: string) => circuitTools.find((t) => t.name === name)!;

describe('time-window tools', () => {
  it('requires the patterns in order', async () => {
    const ok = await tool('expect_sequence').run(
      { patterns: ['GREEN', 'YELLOW', 'RED'], timeout_ms: 0 },
      ctx,
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(JSON.parse(ok.content).matched).toBe(true);
  });

  it('rejects patterns that appear out of order', async () => {
    const ok = await tool('expect_sequence').run(
      { patterns: ['RED', 'GREEN'], timeout_ms: 0 },
      ctx,
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(JSON.parse(ok.content).matched).toBe(false);
  });

  it('clamps the speed to 10x', async () => {
    const ok = await tool('set_simulation_speed').run({ speed: 20 }, ctx);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(JSON.parse(ok.content).speed).toBe(10);
  });

  it('captures serial lines in a window', async () => {
    const ok = await tool('capture_serial').run({ duration_ms: 0 }, ctx);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      const data = JSON.parse(ok.content);
      expect(data.lines).toContain('t=0 N=GREEN');
    }
  });
});
