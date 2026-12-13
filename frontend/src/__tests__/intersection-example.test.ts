import { describe, expect, it } from 'vitest';
import { exampleProjects } from '../data/examples';
import { intersectionExample } from '../data/examples-intersection';

describe('traffic intersection example', () => {
  it('is in the gallery and has the full inventory', () => {
    expect(exampleProjects.some((e) => e.id === intersectionExample.id)).toBe(
      true,
    );
    const ids = intersectionExample.components!.map((c) => c.type);
    expect(ids.filter((t) => t === 'wokwi-led')).toHaveLength(49);
    expect(ids.filter((t) => t === 'wokwi-resistor')).toHaveLength(49);
    expect(ids.filter((t) => t === 'wokwi-buzzer')).toHaveLength(8);
    expect(ids.filter((t) => t === 'wokwi-pushbutton')).toHaveLength(10);
    expect(ids.filter((t) => t === 'velxio-breadboard')).toHaveLength(6);
    expect(ids).toContain('wokwi-lcd1602-i2c');
    expect(intersectionExample.boards?.[0]?.boardKind).toBe('arduino-mega');
  });

  it('wires every endpoint to a declared part or the board', () => {
    const declared = new Set(intersectionExample.components!.map((c) => c.id));
    for (const wire of intersectionExample.wires ?? []) {
      for (const end of [wire.start, wire.end]) {
        expect(
          declared.has(end.componentId) || end.componentId === 'arduino-mega',
        ).toBe(true);
      }
    }
  });

  it('gives every two-terminal part both of its pins', () => {
    const wired = new Set<string>();
    for (const wire of intersectionExample.wires ?? []) {
      wired.add(`${wire.start.componentId}:${wire.start.pinName}`);
      wired.add(`${wire.end.componentId}:${wire.end.pinName}`);
    }
    for (const part of intersectionExample.components!) {
      if (part.type === 'wokwi-led') {
        expect(wired.has(`${part.id}:A`)).toBe(true);
        expect(wired.has(`${part.id}:C`)).toBe(true);
      }
      if (part.type === 'wokwi-pushbutton') {
        expect(wired.has(`${part.id}:1.l`)).toBe(true);
        expect(wired.has(`${part.id}:2.l`)).toBe(true);
      }
      if (part.type === 'wokwi-buzzer') {
        expect(wired.has(`${part.id}:1`)).toBe(true);
        expect(wired.has(`${part.id}:2`)).toBe(true);
      }
      if (part.type === 'wokwi-lcd1602-i2c') {
        for (const pin of ['SDA', 'SCL', 'VCC', 'GND']) {
          expect(wired.has(`${part.id}:${pin}`)).toBe(true);
        }
      }
    }
  });
});
