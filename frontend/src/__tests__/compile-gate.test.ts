import { describe, expect, it } from 'vitest';
import { electricalCompileError } from '../ai/tools/compileGate';

const result = (errors: number) => ({
  errors: Array.from({ length: errors }, (_, i) => ({
    severity: 'error' as const,
    code: 'led-no-resistor' as const,
    message: `LED ${i} has no series resistor`,
  })),
  warnings: [],
  componentsChecked: 1,
});

describe('electricalCompileError', () => {
  it('stays quiet when the solver had nothing to report', () => {
    expect(electricalCompileError(null)).toBeNull();
    expect(electricalCompileError(result(0))).toBeNull();
  });

  it('names the findings and points at verify_circuit', () => {
    const message = electricalCompileError(result(2));
    expect(message).toContain('2 electrical error');
    expect(message).toContain('no series resistor');
    expect(message).toContain('verify_circuit');
  });
});
