import { describe, expect, it } from 'vitest';
import { verifyCircuit } from '../simulation/verify/circuitVerifier';
import { ledSeriesFindings } from '../simulation/verify/ledSeries';
import type { BuildNetlistInput } from '../simulation/spice/types';

function input(
  components: BuildNetlistInput['components'],
  wires: BuildNetlistInput['wires'],
): BuildNetlistInput {
  return {
    components,
    wires,
    boards: [
      {
        id: 'uno',
        boardKind: 'arduino-uno',
        vcc: 5,
        pins: { '13': { type: 'digital', v: 5 } },
        groundPinNames: ['GND'],
      },
    ],
    analysis: { kind: 'op' },
  };
}

const led = { id: 'led1', metadataId: 'led', properties: { color: 'red' } };
const resistor = (id: string) => ({
  id,
  metadataId: 'resistor',
  properties: { value: '220' },
});
const wire = (id: string, a: [string, string], b: [string, string]) => ({
  id,
  start: { componentId: a[0], pinName: a[1] },
  end: { componentId: b[0], pinName: b[1] },
});
const codes = (
  components: BuildNetlistInput['components'],
  wires: BuildNetlistInput['wires'],
) => ledSeriesFindings(input(components, wires)).map((e) => e.code);

describe('led-no-resistor', () => {
  it('flags a 5 V pin driving an LED straight to ground', () => {
    expect(
      codes(
        [led],
        [
          wire('w1', ['uno', '13'], ['led1', 'A']),
          wire('w2', ['led1', 'C'], ['uno', 'GND']),
        ],
      ),
    ).toContain('led-no-resistor');
  });

  it('accepts a resistor between the pin and the LED', () => {
    expect(
      codes(
        [led, resistor('r1')],
        [
          wire('w1', ['uno', '13'], ['r1', '1']),
          wire('w2', ['r1', '2'], ['led1', 'A']),
          wire('w3', ['led1', 'C'], ['uno', 'GND']),
        ],
      ),
    ).not.toContain('led-no-resistor');
  });

  it('accepts one resistor on the far side of two series LEDs', () => {
    const led2 = { ...led, id: 'led2' };
    expect(
      codes(
        [led, led2, resistor('r1')],
        [
          wire('w1', ['uno', '13'], ['led1', 'A']),
          wire('w2', ['led1', 'C'], ['led2', 'A']),
          wire('w3', ['led2', 'C'], ['r1', '1']),
          wire('w4', ['r1', '2'], ['uno', 'GND']),
        ],
      ),
    ).not.toContain('led-no-resistor');
  });

  it('ignores LED modules and unconnected LEDs', () => {
    expect(
      codes(
        [
          { id: 'bar', metadataId: 'led-bar-graph', properties: {} },
          { id: 'loose', metadataId: 'led', properties: {} },
        ],
        [],
      ),
    ).not.toContain('led-no-resistor');
  });

  it('is also reported by verifyCircuit', async () => {
    const result = await verifyCircuit(
      input(
        [led],
        [
          wire('w1', ['uno', '13'], ['led1', 'A']),
          wire('w2', ['led1', 'C'], ['uno', 'GND']),
        ],
      ),
    );
    expect(result.errors.map((e) => e.code)).toContain('led-no-resistor');
  });
});
