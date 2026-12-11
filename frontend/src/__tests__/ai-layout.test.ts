import { describe, expect, it } from 'vitest';
import {
  boxesOverlap,
  computeTidyLayout,
  findFreeCell,
  orderByConnectivity,
  unionBoxes,
} from '../ai/tools/layout';

describe('layout', () => {
  it('unions board boxes', () => {
    expect(
      unionBoxes([
        { left: 0, top: 0, w: 300, h: 200 },
        { left: 340, top: 20, w: 100, h: 100 },
      ]),
    ).toEqual({ left: 0, top: 0, w: 440, h: 200 });
  });

  it('places every part outside the board without overlaps', () => {
    const area = { left: 0, top: 0, w: 300, h: 200 };
    const items = [
      { id: 'a', w: 80, h: 80 },
      { id: 'b', w: 80, h: 80 },
      { id: 'c', w: 200, h: 100 },
      { id: 'd', w: 80, h: 80 },
      { id: 'e', w: 120, h: 60 },
    ];
    const positions = computeTidyLayout(items, area);
    expect(positions.size).toBe(items.length);

    const boxes = items.map((item) => {
      const position = positions.get(item.id)!;
      expect(position.x).toBeGreaterThan(area.left + area.w);
      return { left: position.x, top: position.y, w: item.w, h: item.h };
    });
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(boxesOverlap(boxes[i], boxes[j], 0)).toBe(false);
      }
    }
  });

  it('orders a chain from the board outward', () => {
    const parts = [{ id: 'led' }, { id: 'resistor' }];
    const wires = [
      { start: { componentId: 'uno' }, end: { componentId: 'resistor' } },
      { start: { componentId: 'resistor' }, end: { componentId: 'led' } },
      { start: { componentId: 'led' }, end: { componentId: 'uno' } },
    ];
    expect(orderByConnectivity(parts, ['uno'], wires).map((part) => part.id)).toEqual([
      'resistor',
      'led',
    ]);
  });

  it('skips occupied cells when adding one part', () => {
    const cell = { w: 120, h: 120 };
    const start = { x: 360, y: 0 };
    const occupied = [
      { left: 0, top: 0, w: 300, h: 200 },
      { left: 360, top: 0, w: 80, h: 80 },
    ];
    expect(findFreeCell(occupied, cell, start)).toEqual({ x: 360, y: 140 });
  });
});
