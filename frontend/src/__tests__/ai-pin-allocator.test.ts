import { describe, expect, it } from 'vitest';
import { allocatePins } from '../ai/pins';

describe('allocatePins', () => {
  it('fits the intersection on a Mega', () => {
    const requests = [
      ...Array.from({ length: 49 }, (_, i) => ({ label: `led${i}` })),
      ...Array.from({ length: 10 }, (_, i) => ({ label: `btn${i}` })),
      { label: 'buzzer-ns' },
      { label: 'buzzer-wo' },
      { label: 'lcd-sda', capability: 'i2c-sda' as const },
      { label: 'lcd-scl', capability: 'i2c-scl' as const },
    ];
    const { assignments, unassigned } = allocatePins('arduino-mega', requests);
    expect(unassigned).toEqual([]);
    const pins = assignments.map((a) => a.pin);
    expect(new Set(pins).size).toBe(63);
    expect(pins).not.toContain('0');
    expect(pins).not.toContain('1');
    expect(assignments.find((a) => a.label === 'lcd-sda')?.pin).toBe('20');
    expect(assignments.find((a) => a.label === 'lcd-scl')?.pin).toBe('21');
    const ledPins = assignments
      .filter((a) => a.label.startsWith('led'))
      .map((a) => a.pin);
    expect(ledPins).not.toContain('20');
    expect(ledPins).not.toContain('21');
  });
});
