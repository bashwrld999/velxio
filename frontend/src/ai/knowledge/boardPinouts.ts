/**
 * Board pin tables for the AI: labels, Arduino numbers and what each pin can
 * do. Kept beside the knowledge pages so the model asks for the board it is
 * actually using instead of guessing.
 */

import type { BoardKind } from '../../types/board';

export type BoardPinCapability =
  | 'digital'
  | 'pwm'
  | 'analog'
  | 'i2c-sda'
  | 'i2c-scl'
  | 'serial';

export interface BoardPin {
  label: string;
  number: number;
  capabilities: BoardPinCapability[];
}

function megaPins(): BoardPin[] {
  const pwm = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 44, 45, 46]);
  const pins: BoardPin[] = [];
  for (let number = 0; number <= 53; number += 1) {
    const capabilities: BoardPinCapability[] = ['digital'];
    if (pwm.has(number)) capabilities.push('pwm');
    if (number === 20) capabilities.push('i2c-sda');
    if (number === 21) capabilities.push('i2c-scl');
    if (number === 0 || number === 1) capabilities.push('serial');
    pins.push({ label: String(number), number, capabilities });
  }
  for (let index = 0; index < 16; index += 1) {
    pins.push({
      label: `A${index}`,
      number: 54 + index,
      capabilities: ['digital', 'analog'],
    });
  }
  return pins;
}

function unoPins(): BoardPin[] {
  const pwm = new Set([3, 5, 6, 9, 10, 11]);
  const pins: BoardPin[] = [];
  for (let number = 0; number <= 13; number += 1) {
    const capabilities: BoardPinCapability[] = ['digital'];
    if (pwm.has(number)) capabilities.push('pwm');
    if (number === 0 || number === 1) capabilities.push('serial');
    pins.push({ label: String(number), number, capabilities });
  }
  for (let index = 0; index < 6; index += 1) {
    const capabilities: BoardPinCapability[] = ['digital', 'analog'];
    if (index === 4) capabilities.push('i2c-sda');
    if (index === 5) capabilities.push('i2c-scl');
    pins.push({ label: `A${index}`, number: 14 + index, capabilities });
  }
  return pins;
}

export const BOARD_PINOUTS: Partial<Record<BoardKind, BoardPin[]>> = {
  'arduino-mega': megaPins(),
  'arduino-uno': unoPins(),
};

export const BOARD_POWER: Partial<Record<BoardKind, string[]>> = {
  'arduino-mega': ['5V', '3V3', 'GND', 'VIN'],
  'arduino-uno': ['5V', '3V3', 'GND', 'VIN'],
};
