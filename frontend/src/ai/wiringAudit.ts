/**
 * Wiring audit for the AI panel, shared by `check_wiring` and the compile
 * gate. Adapted from the audit CircuitMuse runs before letting its assistant
 * compile: a part is only complete when every required pin is connected, and
 * a board that drives external parts needs a common ground.
 *
 * Kept DOM-free: the caller supplies pin lookups. The tool passes live canvas
 * geometry; tests can pass stubs.
 */

export interface AuditBoard {
  id: string;
  boardKind: string;
}

export interface AuditComponent {
  id: string;
  metadataId: string;
  properties?: Record<string, unknown>;
}

export interface AuditWire {
  id: string;
  start: { componentId: string; pinName: string };
  end: { componentId: string; pinName: string };
  bb?: boolean;
}

export interface WiringAuditInput {
  boards: AuditBoard[];
  components: AuditComponent[];
  wires: AuditWire[];
}

export interface WiringAuditOptions {
  /** True when the board really exposes this pin. Defaults to accepting it. */
  boardPinExists?: (board: AuditBoard, pinName: string) => boolean;
  /** True when the part really exposes this pin. Defaults to accepting it. */
  componentPinExists?: (component: AuditComponent, pinName: string) => boolean;
  /** Pin names of a mounted part, for the generic fallback rules. */
  componentPins?: (component: AuditComponent) => string[] | null;
  /** Breadboards are wiring surfaces, not parts with signal pins. */
  isWiringSurface?: (component: AuditComponent) => boolean;
}

export interface WiringIssue {
  component_id?: string;
  type?: string;
  reason: string;
  missing_pins?: string[];
  connected_pins?: string[];
}

export interface WiringAuditResult {
  complete: boolean;
  wire_count: number;
  blocking_issues: WiringIssue[];
  warnings: WiringIssue[];
  unconnected_components: WiringIssue[];
  incomplete_components: WiringIssue[];
  orphan_wires: Array<{ wire_id: string; reason: string }>;
  boards_without_ground: string[];
  next_actions: string[];
}

const POWER_PIN = /^(VCC|VDD|V\+|5V|3V3|3\.3V|VIN|VBUS|VSYS|VUSB)$/i;
const GROUND_PIN = /^(GND|GND\.\d+|VSS|AGND|DGND|0V)$/i;
const OPTIONAL_PIN = /^(NC|N\.C\.|RESERVED|MOUNT|MP|PAD|EP|XDA|XCL|AD0|INT|CSB|SDO|DOUT|V0|RW)$/i;
const SUPPLY_MODULE =
  /^(dht|bmp|mpu|ssd|oled|lcd|servo|relay|neopixel|microsd|ds1|ds3|pcf|a4988|74hc|hc-sr04|potentiometer)/i;

interface RequiredPinRule {
  match: RegExp;
  /** Every one of these pins must be connected. */
  pins?: string[];
  /** At least one of these pins must be connected. */
  anyOf?: string[];
  /** At least one pin from each group must be connected. */
  groups?: string[][];
}

const numeric = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);

/** Required pins for the parts the AI panel builds most. Anything else falls
 *  back to the mounted pin list, then to the two-distinct-pin rule. */
const REQUIRED_PINS: RequiredPinRule[] = [
  { match: /^led$/, pins: ['A', 'C'] },
  { match: /^rgb-led$/, pins: ['R', 'G', 'B', 'COM'] },
  { match: /^led-bar-graph$/, groups: [numeric('A', 10), numeric('C', 10)] },
  { match: /^resistor(-|$)/, pins: ['1', '2'] },
  { match: /^buzzer$/, pins: ['1', '2'] },
  { match: /^potentiometer$|^slide-potentiometer$/, pins: ['VCC', 'GND', 'SIG'] },
  { match: /^servo$/, pins: ['GND', 'V+', 'PWM'] },
  { match: /^dht22$/, pins: ['VCC', 'GND', 'SDA'] },
  { match: /^hc-sr04$/, pins: ['VCC', 'GND', 'TRIG', 'ECHO'] },
  { match: /^mpu6050$|^bmp280$/, pins: ['VCC', 'GND', 'SCL', 'SDA'] },
  { match: /^ssd1306$|^oled-ssd1306$/, pins: ['VCC', 'GND', 'SCL', 'SDA'] },
  { match: /^lcd1602-i2c$|^lcd2004-i2c$/, pins: ['VCC', 'GND', 'SCL', 'SDA'] },
  { match: /^neopixel$/, pins: ['VDD', 'VSS', 'DIN'] },
  { match: /^neopixel-matrix$/, pins: ['GND', 'VCC', 'DIN'] },
  { match: /^7segment$/, pins: ['COM'], anyOf: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'DP'] },
  { match: /^relay$/, pins: ['COIL+', 'COIL-'] },
  { match: /^microsd-card$/, pins: ['VCC', 'GND', 'SCK', 'CS', 'DI', 'DO'] },
  { match: /^ds1307$/, pins: ['5V', 'GND', 'SDA', 'SCL'] },
  { match: /^a4988$/, pins: ['VDD', 'GND', 'STEP', 'DIR'] },
  { match: /^74hc595$/, pins: ['VCC', 'GND', 'DS', 'SHCP', 'STCP'] },
];

function normalizePin(value: unknown): string {
  return String(value ?? '').trim();
}

function pinsForPart(
  component: AuditComponent,
  domPins: string[] | null,
): { required: string[]; anyOf: string[]; groups: string[][]; known: boolean } {
  const id = component.metadataId.toLowerCase();
  const rule = REQUIRED_PINS.find((entry) => entry.match.test(id));
  if (rule) {
    return {
      required: rule.pins ?? [],
      anyOf: rule.anyOf ?? [],
      groups: rule.groups ?? [],
      known: true,
    };
  }
  if (domPins && domPins.length > 0) {
    const useful = domPins.filter((pin) => !OPTIONAL_PIN.test(pin));
    if (useful.length <= 2) {
      return { required: useful, anyOf: [], groups: [], known: true };
    }
    return { required: [], anyOf: useful, groups: [], known: true };
  }
  return { required: [], anyOf: [], groups: [], known: false };
}

/** Pushbuttons have two left and two right pins wired as two contacts. Two
 *  wires on the same side do nothing. */
function pushbuttonIncomplete(connected: Set<string>): boolean {
  const hasLeft = [...connected].some((pin) => /\.l$/i.test(pin) || /^l/i.test(pin));
  const hasRight = [...connected].some((pin) => /\.r$/i.test(pin) || /^r/i.test(pin));
  const plain = [...connected].filter((pin) => !/\.(l|r)$/i.test(pin));
  if (hasLeft && hasRight) return false;
  return hasLeft || hasRight || plain.length === 1;
}

export function auditWiring(
  input: WiringAuditInput,
  options: WiringAuditOptions = {},
): WiringAuditResult {
  const boardIds = new Set(input.boards.map((board) => board.id));
  const componentIds = new Set(input.components.map((component) => component.id));
  const knownParts = new Set<string>([...boardIds, ...componentIds]);
  const wires = input.wires ?? [];
  const connectedByPart = new Map<string, Set<string>>();
  const wireIds = new Set<string>();
  const blocking: WiringIssue[] = [];
  const warnings: WiringIssue[] = [];
  const orphanWires: Array<{ wire_id: string; reason: string }> = [];

  const connect = (partId: string, pin: string) => {
    const set = connectedByPart.get(partId) ?? new Set<string>();
    set.add(pin);
    connectedByPart.set(partId, set);
  };

  for (const wire of wires) {
    const wireId = String(wire.id ?? '');
    if (wireId && wireIds.has(wireId)) {
      warnings.push({
        reason: `Duplicate wire id ${wireId}; keep ids unique so remove_wire targets one wire.`,
      });
    }
    wireIds.add(wireId);

    const fromId = wire.start?.componentId;
    const toId = wire.end?.componentId;
    const fromPin = normalizePin(wire.start?.pinName);
    const toPin = normalizePin(wire.end?.pinName);
    if (!fromId || !toId || !fromPin || !toPin) {
      orphanWires.push({ wire_id: wireId, reason: 'Wire has an empty endpoint.' });
      continue;
    }
    if (fromId === toId && fromPin === toPin) {
      blocking.push({ reason: `Wire ${wireId} connects ${fromId}:${fromPin} to itself.` });
      continue;
    }
    if (!knownParts.has(fromId)) {
      orphanWires.push({
        wire_id: wireId,
        reason: `Missing part ${fromId} on the from endpoint.`,
      });
      continue;
    }
    if (!knownParts.has(toId)) {
      orphanWires.push({
        wire_id: wireId,
        reason: `Missing part ${toId} on the to endpoint.`,
      });
      continue;
    }

    const fromBoard = input.boards.find((board) => board.id === fromId);
    if (
      fromBoard &&
      options.boardPinExists &&
      !options.boardPinExists(fromBoard, fromPin)
    ) {
      blocking.push({
        component_id: fromId,
        type: fromBoard.boardKind,
        reason: `Board pin ${fromPin} does not exist on ${fromBoard.boardKind}.`,
        connected_pins: [fromPin],
      });
    }
    const toBoard = input.boards.find((board) => board.id === toId);
    if (toBoard && options.boardPinExists && !options.boardPinExists(toBoard, toPin)) {
      blocking.push({
        component_id: toId,
        type: toBoard.boardKind,
        reason: `Board pin ${toPin} does not exist on ${toBoard.boardKind}.`,
        connected_pins: [toPin],
      });
    }

    const fromComponent = input.components.find((component) => component.id === fromId);
    const toComponent = input.components.find((component) => component.id === toId);
    for (const [component, pin, id] of [
      [fromComponent, fromPin, fromId],
      [toComponent, toPin, toId],
    ] as const) {
      if (
        component &&
        options.componentPinExists &&
        !options.componentPinExists(component, pin)
      ) {
        blocking.push({
          component_id: id,
          type: component.metadataId,
          reason: `${component.metadataId} ${id} has no pin named "${pin}".`,
          connected_pins: [pin],
        });
      }
    }

    connect(fromId, fromPin);
    connect(toId, toPin);
  }

  const isSurface = options.isWiringSurface ?? (() => false);
  const unconnected: WiringIssue[] = [];
  const incomplete: WiringIssue[] = [];

  for (const component of input.components) {
    if (isSurface(component)) continue;
    const connected = connectedByPart.get(component.id) ?? new Set<string>();
    if (connected.size === 0) {
      const issue: WiringIssue = {
        component_id: component.id,
        type: component.metadataId,
        reason: `${component.metadataId} ${component.id} has no wires.`,
        connected_pins: [],
      };
      unconnected.push(issue);
      blocking.push(issue);
      continue;
    }

    const domPins = options.componentPins?.(component) ?? null;
    const { required, anyOf, groups, known } = pinsForPart(component, domPins);

    if (connected.size < 2) {
      const missingPins = known
        ? [
            ...required.filter((pin) => !connected.has(pin)),
            ...(anyOf.length > 0 && !anyOf.some((pin) => connected.has(pin)) ? anyOf : []),
            ...groups
              .filter((group) => !group.some((pin) => connected.has(pin)))
              .map((group) => `one of ${group.join(' or ')}`),
          ]
        : [];
      const issue: WiringIssue = {
        component_id: component.id,
        type: component.metadataId,
        reason: `${component.metadataId} ${component.id} has only one pin wired (${[
          ...connected,
        ].join(', ')}); a two-terminal part needs both terminals.`,
        missing_pins: missingPins,
        connected_pins: [...connected],
      };
      incomplete.push(issue);
      blocking.push(issue);
      continue;
    }

    if (/^pushbutton/.test(component.metadataId) && pushbuttonIncomplete(connected)) {
      const issue: WiringIssue = {
        component_id: component.id,
        type: component.metadataId,
        reason: `Pushbutton ${component.id} is wired on only one contact side. Connect one pin from the left pair (1.l/2.l) and one from the right pair (1.r/2.r).`,
        connected_pins: [...connected],
      };
      incomplete.push(issue);
      blocking.push(issue);
      continue;
    }

    const missing = required.filter((pin) => !connected.has(pin));
    const hasAnyOf = anyOf.length === 0 || anyOf.some((pin) => connected.has(pin));
    const missingGroups = groups.filter((group) => !group.some((pin) => connected.has(pin)));

    if (known && (missing.length > 0 || !hasAnyOf || missingGroups.length > 0)) {
      const missingList = [
        ...missing,
        ...(hasAnyOf ? [] : anyOf),
        ...missingGroups.map((group) => `one of ${group.join(' or ')}`),
      ];
      const issue: WiringIssue = {
        component_id: component.id,
        type: component.metadataId,
        reason: `${component.metadataId} ${component.id} is missing required pin connections: ${missingList.join(', ')}.`,
        missing_pins: missingList,
        connected_pins: [...connected],
      };
      incomplete.push(issue);
      blocking.push(issue);
      continue;
    }

    const hasPower = [...connected].some((pin) => POWER_PIN.test(pin));
    const hasGround = [...connected].some((pin) => GROUND_PIN.test(pin));
    if (hasPower && !hasGround) {
      const issue: WiringIssue = {
        component_id: component.id,
        type: component.metadataId,
        reason: `${component.metadataId} ${component.id} has power wired but no ground.`,
        connected_pins: [...connected],
      };
      incomplete.push(issue);
      blocking.push(issue);
      continue;
    }
    if (hasGround && !hasPower && SUPPLY_MODULE.test(component.metadataId)) {
      warnings.push({
        component_id: component.id,
        type: component.metadataId,
        reason: `${component.metadataId} ${component.id} has ground wired but no supply pin.`,
        connected_pins: [...connected],
      });
    }
  }

  const boardsWithoutGround: string[] = [];
  if (input.components.length > 0) {
    for (const board of input.boards) {
      const pins = connectedByPart.get(board.id) ?? new Set<string>();
      if (pins.size === 0) continue;
      if ([...pins].some((pin) => GROUND_PIN.test(pin))) continue;
      boardsWithoutGround.push(board.id);
      blocking.push({
        component_id: board.id,
        type: board.boardKind,
        reason: `Board ${board.id} has wires but no ground connection. Connect a board GND pin to the common ground.`,
        connected_pins: [...pins],
      });
    }
  }

  const nextActions: string[] = [];
  if (unconnected.length > 0) {
    nextActions.push(
      `Wire every unconnected part: ${unconnected
        .map((issue) => `${issue.component_id} (${issue.type})`)
        .join(', ')}.`,
    );
  }
  if (incomplete.length > 0) {
    nextActions.push(
      `Complete the missing pins: ${incomplete
        .map(
          (issue) =>
            `${issue.component_id}: ${(issue.missing_pins ?? []).join(', ') || issue.reason}`,
        )
        .join('; ')}.`,
    );
  }
  if (orphanWires.length > 0) {
    nextActions.push(
      `Remove or repair orphan wires: ${orphanWires.map((wire) => wire.wire_id).join(', ')}.`,
    );
  }
  if (boardsWithoutGround.length > 0) {
    nextActions.push(`Connect ground on boards: ${boardsWithoutGround.join(', ')}.`);
  }
  if (nextActions.length === 0) {
    nextActions.push('Wiring is complete. Compile and run.');
  }

  return {
    complete: blocking.length === 0,
    wire_count: wires.length,
    blocking_issues: blocking,
    warnings,
    unconnected_components: unconnected,
    incomplete_components: incomplete,
    orphan_wires: orphanWires,
    boards_without_ground: boardsWithoutGround,
    next_actions: nextActions,
  };
}
