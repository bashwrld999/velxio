/**
 * The intersection firmware, on the real AVR core.
 *
 * Compiles the example's sketch for the Mega with VELXIO_FAST=100 (every
 * firmware duration is divided by 100, so a 13 s cycle runs in 0.13 s of
 * simulated time), boots it on avr8js, presses the buttons and reads the
 * serial mirror. Skips cleanly when arduino-cli or LiquidCrystal_I2C is
 * missing; the acceptance script covers the display separately.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { AVRSimulator } from '../simulation/AVRSimulator';
import { PinManager } from '../simulation/PinManager';
import { intersectionExample } from '../data/examples-intersection';

const CLI = (() => {
  const result = spawnSync('arduino-cli', ['version'], { encoding: 'utf-8' });
  return !result.error && result.status === 0;
})();

function hasLibrary(header: string): boolean {
  if (!CLI) return false;
  const dir = mkdtempSync(join(tmpdir(), 'velxio-libprobe-'));
  const sketch = join(dir, 'probe');
  mkdirSync(sketch);
  writeFileSync(
    join(sketch, 'probe.ino'),
    `#include <${header}>\nvoid setup(){}\nvoid loop(){}\n`,
  );
  const result = spawnSync(
    'arduino-cli',
    ['compile', '--fqbn', 'arduino:avr:mega', sketch],
    { encoding: 'utf-8', timeout: 60_000 },
  );
  return result.status === 0;
}

const LIBRARY = CLI ? hasLibrary('LiquidCrystal_I2C.h') : false;
const AVAILABLE = CLI && LIBRARY;

let HEX: string | null = null;

beforeAll(() => {
  if (!AVAILABLE) return;
  const dir = mkdtempSync(join(tmpdir(), 'velxio-intersection-'));
  const sketch = join(dir, 'intersection');
  mkdirSync(sketch);
  writeFileSync(join(sketch, 'intersection.ino'), intersectionExample.code);
  const build = join(dir, 'build');
  mkdirSync(build);
  const result = spawnSync(
    'arduino-cli',
    [
      'compile',
      '--fqbn',
      'arduino:avr:mega',
      '--build-property',
      'compiler.cpp.extra_flags=-DVELXIO_FAST=100',
      '--output-dir',
      build,
      '--build-path',
      build,
      sketch,
    ],
    { encoding: 'utf-8', timeout: 180_000 },
  );
  if (result.status !== 0) {
    throw new Error(`intersection compile failed:\n${result.stderr}\n${result.stdout}`);
  }
  const hex = join(build, 'intersection.ino.hex');
  HEX = existsSync(hex) ? readFileSync(hex, 'utf-8') : null;
});

function boot() {
  const pm = new PinManager();
  const sim = new AVRSimulator(pm, 'mega');
  let output = '';
  sim.onSerialData = (chunk: string) => {
    output += chunk;
  };
  sim.loadHex(HEX!);
  // The canvas would hold the active-low buttons HIGH through their pull-ups;
  // drive that externally so the raw AVR does not read them as pressed.
  for (let pin = 54; pin <= 63; pin += 1) sim.setPinState(pin, true);
  return { sim, output: () => output, pm };
}

function step(sim: AVRSimulator, count: number): void {
  for (let index = 0; index < count; index += 1) sim.step();
}

describe.runIf(AVAILABLE)('intersection firmware', () => {
  it('starts with north/south green and east/west red', () => {
    const { sim, output } = boot();
    step(sim, 400_000);
    expect(output()).toContain('N=GREEN');
    expect(output()).toContain('W=RED');
    expect(output()).toContain('LCD1=');
  });

  it('runs the request, night and RTW states', () => {
    const { sim, output } = boot();
    step(sim, 20_000_000);
    const text = output();
    const yellow = text.indexOf('N=YELLOW');
    const red = text.indexOf('N=RED');
    const ped = text.indexOf('PNS=GREEN');
    expect(yellow).toBeGreaterThanOrEqual(0);
    expect(red).toBeGreaterThan(yellow);
    expect(ped).toBeGreaterThan(red);
    expect(text).toContain('MODE=NIGHT');
    expect(text).toContain('N=YELLOW-FLASH');
    expect(text).toContain('RTW=E');

    // The brief's hard rule: N/S vehicles may not be green while the N/S
    // pedestrian heads are green.
    for (const line of text.split('\n')) {
      if (line.includes('N=GREEN')) expect(line).not.toContain('PNS=GREEN');
    }
  });

});
