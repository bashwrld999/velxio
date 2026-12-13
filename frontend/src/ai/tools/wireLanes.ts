/**
 * Parallel wire lanes and the colour convention.
 *
 * Wires that leave the same pin are numbered; the builder offsets each one
 * perpendicular to its run so a bundle reads as separate wires instead of one
 * thick line. Colours follow the rails: red for power, black for ground,
 * yellow for signals.
 */

export interface LaneWire {
  id: string;
  start: { componentId: string; pinName: string };
}

export function laneIndexFor(wires: LaneWire[]): Map<string, number> {
  const seen = new Map<string, number>();
  const lanes = new Map<string, number>();
  for (const wire of wires) {
    const key = `${wire.start.componentId}:${wire.start.pinName}`;
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    lanes.set(wire.id, index);
  }
  return lanes;
}

export function laneOffset(index: number, pitch = 6): number {
  return index * pitch;
}

const GROUND = new Set(['GND', 'GND.1', 'GND.2', 'GND.3', 'VSS', '-', '−']);
const POWER = new Set(['5V', '3V3', '3.3V', 'VCC', 'VDD', 'VIN', 'IOREF']);

/** Red for a supply, black for ground, yellow for a signal. */
export function defaultWireColor(...pins: string[]): string {
  const labels = pins.map((pin) => pin.trim().toUpperCase());
  if (labels.some((label) => GROUND.has(label))) return '#000000';
  if (labels.some((label) => POWER.has(label))) return '#ff0000';
  return '#ffaa00';
}

/** Shift a wire's interior points sideways, keeping its endpoints on pins. */
export function offsetWaypoints(
  waypoints: Array<{ x: number; y: number }>,
  offset: number,
): Array<{ x: number; y: number }> {
  if (waypoints.length < 2 || offset === 0) {
    return waypoints.map((point) => ({ ...point }));
  }
  const first = waypoints[0]!;
  const last = waypoints[waypoints.length - 1]!;
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return waypoints.map((point) => ({ ...point }));
  const nx = -dy / length;
  const ny = dx / length;
  return waypoints.map((point) => ({
    x: Math.round(point.x + nx * offset),
    y: Math.round(point.y + ny * offset),
  }));
}
