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

/**
 * Arrange every item in a measured grid to the right of the boards. One
 * column for a few parts, two or three for larger circuits; each cell is
 * sized by the largest part so nothing overlaps.
 */
export function computeTidyLayout(
  items: LayoutItem[],
  area: Box | null,
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  if (items.length === 0) return positions;

  const cellW = Math.max(120, ...items.map((item) => item.w)) + 32;
  const cellH = Math.max(100, ...items.map((item) => item.h)) + 32;
  const columns = items.length <= 1 ? 1 : items.length <= 8 ? 2 : 3;
  const startX = area ? area.left + area.w + 48 : 40;
  const startY = area ? area.top : 40;

  items.forEach((item, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    positions.set(item.id, {
      x: Math.round(startX + col * cellW),
      y: Math.round(startY + row * cellH),
    });
  });
  return positions;
}
