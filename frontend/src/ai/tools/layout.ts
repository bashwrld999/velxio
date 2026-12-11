/** Pure layout helpers for the AI's circuit placement and tidy pass. */

export interface Box {
  left: number;
  top: number;
  w: number;
  h: number;
}

export interface LayoutItem {
  id: string;
  w: number;
  h: number;
}

export function unionBoxes(boxes: Box[]): Box | null {
  if (boxes.length === 0) return null;
  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));
  const right = Math.max(...boxes.map((box) => box.left + box.w));
  const bottom = Math.max(...boxes.map((box) => box.top + box.h));
  return { left, top, w: right - left, h: bottom - top };
}

export function boxesOverlap(a: Box, b: Box, gap: number): boolean {
  return (
    a.left < b.left + b.w + gap &&
    b.left < a.left + a.w + gap &&
    a.top < b.top + b.h + gap &&
    b.top < a.top + a.h + gap
  );
}

interface ConnectivityNode {
  id: string;
}

interface ConnectivityWire {
  start: { componentId: string };
  end: { componentId: string };
}

/**
 * Order parts by the circuit graph, starting at the boards. A chain that is
 * electrically board → resistor → LED → GND is laid out in that order, so
 * the wires flow outward instead of doubling back to a part added earlier.
 */
export function orderByConnectivity<T extends ConnectivityNode>(
  components: T[],
  boardIds: string[],
  wires: ConnectivityWire[],
): T[] {
  const adjacency = new Map<string, Set<string>>();
  const setFor = (id: string): Set<string> => {
    let set = adjacency.get(id);
    if (!set) {
      set = new Set<string>();
      adjacency.set(id, set);
    }
    return set;
  };
  const connect = (a: string, b: string) => {
    if (!a || !b || a === b) return;
    setFor(a).add(b);
    setFor(b).add(a);
  };
  for (const wire of wires) {
    connect(wire.start.componentId, wire.end.componentId);
  }

  const byId = new Map(components.map((component) => [component.id, component]));
  const ordered: T[] = [];
  const visited = new Set<string>();
  const queue: string[] = [...boardIds];

  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const neighbor of adjacency.get(id) ?? []) {
      if (visited.has(neighbor)) continue;
      visited.add(neighbor);
      const component = byId.get(neighbor);
      if (component) ordered.push(component);
      queue.push(neighbor);
    }
  }

  for (const component of components) {
    if (!visited.has(component.id)) ordered.push(component);
  }
  return ordered;
}

/**
 * First free cell scanning columns right of `start`, then rows downward.
 * Used when adding one part: existing parts and boards are hard obstacles.
 */
export function findFreeCell(
  occupied: Box[],
  cell: { w: number; h: number },
  start: { x: number; y: number },
  gap = 20,
  columns = 6,
  rows = 40,
): { x: number; y: number } {
  for (let col = 0; col < columns; col += 1) {
    for (let row = 0; row < rows; row += 1) {
      const candidate: Box = {
        left: start.x + col * (cell.w + gap),
        top: start.y + row * (cell.h + gap),
        w: cell.w,
        h: cell.h,
      };
      if (!occupied.some((box) => boxesOverlap(candidate, box, gap))) {
        return { x: Math.round(candidate.left), y: Math.round(candidate.top) };
      }
    }
  }
  return { x: start.x, y: start.y };
}

/** Parts per row. Fixed so adding the next part never re-flows the row
 *  already on the canvas: item N keeps the exact slot it was placed in. */
export const MAX_PARTS_PER_ROW = 4;

/**
 * Arrange every item in a compact row beside the boards, centered on
 * `anchorY` (the connected board pin's height) so the signal wires run
 * horizontally. Four parts share a row; larger circuits wrap into rows sized
 * by the tallest part.
 *
 * Positions are stable as items are appended: existing items keep their slot
 * even when the row wraps or a taller part joins, which lets add_component
 * drop a part exactly where the final row would put it.
 */
export function computeTidyLayout(
  items: LayoutItem[],
  area: Box | null,
  anchorY?: number,
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  if (items.length === 0) return positions;

  const columns = MAX_PARTS_PER_ROW;
  const startX = area ? area.left + area.w + 32 : 40;
  const tallest = Math.max(...items.map((item) => item.h));
  let centerY = anchorY ?? (area ? area.top + tallest / 2 : 40 + tallest / 2);

  for (let index = 0; index < items.length; index += columns) {
    const row = items.slice(index, index + columns);
    let x = startX;
    for (const item of row) {
      positions.set(item.id, {
        x: Math.round(x),
        y: Math.round(centerY - item.h / 2),
      });
      x += item.w + 24;
    }
    centerY += tallest + 24;
  }
  return positions;
}
