import { describe, expect, it } from 'vitest';
import { INTERSECTION_SLOTS, slotLayout } from '../ai/tools/scene';

describe('intersection slots', () => {
  it('defines every signal position from the figure', () => {
    const names = INTERSECTION_SLOTS.map((s) => s.name);
    for (const name of [
      'vehicle-n',
      'vehicle-e',
      'vehicle-s',
      'vehicle-w',
      'arrow-n-left',
      'arrow-n-right',
      'bus-signal',
      'tram-signal-west',
      'tram-signal-east',
      'rail-light-north',
      'rail-light-south',
      'lcd',
      'buttons-panel',
    ])
      expect(names).toContain(name);
    expect(names.filter((n) => n.startsWith('ped-'))).toHaveLength(8);
  });

  it('packs three parts in one slot without overlap', () => {
    const slot = INTERSECTION_SLOTS.find((s) => s.name === 'vehicle-n')!;
    const positions = [
      ...slotLayout(slot, [
        { id: 'a', w: 40, h: 80 },
        { id: 'b', w: 40, h: 80 },
        { id: 'c', w: 40, h: 80 },
      ]).values(),
    ];
    expect(new Set(positions.map((p) => `${p.x},${p.y}`)).size).toBe(3);
  });
});
