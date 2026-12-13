import { describe, expect, it } from 'vitest';
import {
  defaultWireColor,
  laneIndexFor,
  offsetWaypoints,
} from '../ai/tools/wireLanes';

describe('wire lanes', () => {
  it('numbers wires leaving the same pin in order', () => {
    const wires = [1, 2, 3].map((n) => ({
      id: `w${n}`,
      start: { componentId: 'mega', pinName: '13' },
      end: { componentId: `led${n}`, pinName: 'A' },
    }));
    const lanes = laneIndexFor(wires);
    expect([...lanes.values()]).toEqual([0, 1, 2]);
  });

  it('colours power and ground by their rails', () => {
    expect(defaultWireColor('13', 'GND')).toBe('#000000');
    expect(defaultWireColor('5V', '13')).toBe('#ff0000');
    expect(defaultWireColor('13', 'A')).toBe('#ffaa00');
  });

  it('offsets a wire bundle perpendicular to its run', () => {
    const shifted = offsetWaypoints(
      [
        { x: 50, y: 0 },
        { x: 50, y: 100 },
      ],
      6,
    );
    expect(shifted).not.toEqual([
      { x: 50, y: 0 },
      { x: 50, y: 100 },
    ]);
    expect(shifted[0]!.x).not.toBe(50);
  });
});
