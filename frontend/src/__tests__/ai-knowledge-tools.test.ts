import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  getBoardPinout,
  getComponentDocs,
  getKnowledge,
} from '../ai/tools/knowledge';

const ctx = { doc: new Y.Doc(), groupId: 'g1', projectId: 'p1' };

describe('knowledge tools', () => {
  it('lists every Mega pin with its capabilities', async () => {
    const result = await getBoardPinout.run(
      { board_kind: 'arduino-mega' },
      ctx,
    );
    expect(result.ok).toBe(true);
    const data = JSON.parse(result.ok ? result.content : '{}');
    expect(data.pins).toHaveLength(70);
    expect(data.pins.find((p: any) => p.label === 'A0').number).toBe(54);
    expect(
      data.pins.find((p: any) => p.label === '20').capabilities,
    ).toContain('i2c-sda');
    expect(
      data.pins.find((p: any) => p.label === '21').capabilities,
    ).toContain('i2c-scl');
    expect(data.power).toContain('5V');
    expect(data.power).toContain('GND');
  });

  it('returns the Uno I²C pins on A4/A5', async () => {
    const result = await getBoardPinout.run(
      { board_kind: 'arduino-uno' },
      ctx,
    );
    const data = JSON.parse(result.ok ? result.content : '{}');
    expect(
      data.pins.find((p: any) => p.label === 'A4').capabilities,
    ).toContain('i2c-sda');
  });

  it('returns a component datasheet and a power page', async () => {
    const doc = await getComponentDocs.run({ component_id: 'led' }, ctx);
    expect(doc.ok && doc.content).toContain('LED');
    const page = await getKnowledge.run({ topic: 'power' }, ctx);
    expect(page.ok && page.content).toContain('current');
  });

  it('names the known topics when a topic is missing', async () => {
    const result = await getKnowledge.run({ topic: 'nope' }, ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('power');
  });
});
