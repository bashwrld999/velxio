/**
 * Named positions for a traffic intersection on the canvas. The model
 * assigns a part to a slot; the coordinates stay computed, so the scene reads
 * like the reference figure instead of a row of columns.
 */

export interface SceneSlot {
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  direction: 'down' | 'up' | 'left' | 'right';
}

function slot(
  name: string,
  x: number,
  y: number,
  w = 200,
  h = 260,
  direction: SceneSlot['direction'] = 'down',
): SceneSlot {
  return { name, x, y, w, h, direction };
}

/** A 1600×1200 scene: board top-left, intersection centred. */
export const INTERSECTION_SLOTS: SceneSlot[] = [
  slot('vehicle-n', 720, 120),
  slot('vehicle-e', 1180, 470, 260, 200),
  slot('vehicle-s', 720, 900),
  slot('vehicle-w', 380, 470, 260, 200),

  slot('ped-north-left', 430, 240, 170, 150),
  slot('ped-north-right', 1010, 240, 170, 150),
  slot('ped-east-left', 1130, 300, 170, 150),
  slot('ped-east-right', 1130, 720, 170, 150),
  slot('ped-south-left', 1010, 900, 170, 150),
  slot('ped-south-right', 430, 900, 170, 150),
  slot('ped-west-left', 300, 720, 170, 150),
  slot('ped-west-right', 300, 300, 170, 150),

  slot('arrow-n-left', 610, 140, 90, 120),
  slot('arrow-n-right', 900, 140, 90, 120),
  slot('arrow-e-left', 1200, 380, 90, 120),
  slot('arrow-e-right', 1200, 660, 90, 120),
  slot('arrow-s-left', 900, 960, 90, 120),
  slot('arrow-s-right', 610, 960, 90, 120),
  slot('arrow-w-left', 300, 660, 90, 120),
  slot('arrow-w-right', 300, 380, 90, 120),

  slot('bus-signal', 180, 520, 90, 260),
  slot('tram-signal-west', 900, 1060, 90, 260),
  slot('tram-signal-east', 1150, 1060, 90, 260),
  slot('rail-light-north', 620, 1060, 90, 220),
  slot('rail-light-south', 1280, 1060, 90, 220),

  slot('lcd', 80, 900, 320, 160),
  slot('buttons-panel', 80, 1080, 420, 120),
  slot('buzzer-ns', 500, 180, 120, 120),
  slot('buzzer-wo', 500, 980, 120, 120),
];

export function slotByName(name: string): SceneSlot | undefined {
  return INTERSECTION_SLOTS.find((entry) => entry.name === name);
}

/** Pack items along the slot's direction, 16 px apart. */
export function slotLayout(
  slot: SceneSlot,
  items: Array<{ id: string; w: number; h: number }>,
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  let x = slot.x;
  let y = slot.y;
  for (const item of items) {
    positions.set(item.id, { x: Math.round(x), y: Math.round(y) });
    if (slot.direction === 'down') y += item.h + 16;
    else if (slot.direction === 'up') y -= item.h + 16;
    else if (slot.direction === 'right') x += item.w + 16;
    else x -= item.w + 16;
  }
  return positions;
}
