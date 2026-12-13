/**
 * Pin allocation for a planned build.
 *
 * Capability-constrained requests are placed first, so a bus that needs
 * SDA/SCL keeps 20/21 on a Mega before the unconstrained LEDs and buttons
 * take the low pins. The serial pins 0/1 are avoided unless nothing else is
 * left.
 */

import { BOARD_PINOUTS } from './knowledge/boardPinouts';
import type { BoardPin, BoardPinCapability } from './knowledge/boardPinouts';
import type { BoardKind } from '../types/board';

export interface PinRequest {
  label: string;
  capability?: BoardPinCapability;
  /** Pin labels this request must not take. */
  avoid?: string[];
}

export interface PinAssignment {
  label: string;
  pin: string;
}

export interface PinAllocation {
  assignments: PinAssignment[];
  unassigned: PinRequest[];
}

function supports(pin: BoardPin, capability?: BoardPinCapability): boolean {
  if (!capability) return true;
  return pin.capabilities.includes(capability);
}

export function allocatePins(
  boardKind: BoardKind,
  requests: PinRequest[],
): PinAllocation {
  const pins = BOARD_PINOUTS[boardKind];
  if (!pins || pins.length === 0) {
    return { assignments: [], unassigned: [...requests] };
  }

  const used = new Set<string>();
  const assignments: PinAssignment[] = [];
  const unassigned: PinRequest[] = [];

  const ordered = [...requests].sort(
    (a, b) => Number(!a.capability) - Number(!b.capability),
  );

  const take = (request: PinRequest, allowSerial: boolean): boolean => {
    const avoid = new Set(request.avoid ?? []);
    const pin = pins.find(
      (candidate) =>
        !used.has(candidate.label) &&
        !avoid.has(candidate.label) &&
        supports(candidate, request.capability) &&
        (allowSerial || (candidate.label !== '0' && candidate.label !== '1')),
    );
    if (!pin) return false;
    used.add(pin.label);
    assignments.push({ label: request.label, pin: pin.label });
    return true;
  };

  for (const request of ordered) {
    if (!take(request, false)) unassigned.push(request);
  }
  // Only when the board is otherwise full do the serial pins get offered.
  for (const request of unassigned.splice(0)) {
    if (take(request, true)) continue;
    unassigned.push(request);
  }

  return { assignments, unassigned };
}
