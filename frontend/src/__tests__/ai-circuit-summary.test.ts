import { describe, expect, it } from 'vitest';
import { summarizeCircuit } from '../ai/circuitSummary';

function circuit(parts: number) {
  return {
    boards: [{ id: 'mega', boardKind: 'arduino-mega' }],
    components: Array.from({ length: parts }, (_, i) => ({
      id: `led${i}`,
      metadataId: 'led',
      properties: { slot: `vehicle-${'nesw'[i % 4]}` },
    })),
    wires: Array.from({ length: parts }, (_, i) => ({
      id: `w${i}`,
      start: { componentId: 'mega', pinName: String(2 + i) },
      end: { componentId: `led${i}`, pinName: 'A' },
    })),
  };
}

describe('summarizeCircuit', () => {
  it('keeps 125 parts under the prompt budget', () => {
    const summary = summarizeCircuit(circuit(125));
    expect(summary.totalParts).toBe(125);
    expect(summary.grouped).toBe(true);
    expect(summary.text.length).toBeLessThan(3000);
    expect(summary.text).toContain('vehicle-n');
    expect(summary.text).toContain('125');
  });

  it('lists every part while the circuit is small', () => {
    const summary = summarizeCircuit(circuit(6));
    expect(summary.grouped).toBe(false);
    expect(summary.text).toContain('led0');
  });
});
