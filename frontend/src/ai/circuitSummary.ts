/**
 * A compact description of the canvas for the system prompt. Small circuits
 * list every part; large ones group by scene slot (or "unassigned") and show
 * a few example ids per group, so a 125-part build costs a few hundred
 * characters instead of tens of thousands.
 */

export interface CircuitLike {
  boards: Array<{ id: string; boardKind: string }>;
  components: Array<{
    id: string;
    metadataId: string;
    properties?: Record<string, unknown>;
  }>;
  wires: Array<{
    id: string;
    start: { componentId: string; pinName: string };
    end: { componentId: string; pinName: string };
  }>;
}

export interface CircuitSummary {
  text: string;
  totalParts: number;
  grouped: boolean;
}

const MAX_LISTED_PARTS = 30;
const MAX_GROUP_EXAMPLES = 3;

export function summarizeCircuit(
  circuit: CircuitLike,
  opts: { maxChars?: number } = {},
): CircuitSummary {
  const maxChars = opts.maxChars ?? 3000;
  const totalParts = circuit.components.length;
  const boards =
    circuit.boards.map((board) => `${board.id}(${board.boardKind})`).join(', ') ||
    '(none)';

  const groups = new Map<
    string,
    Array<{ id: string; metadataId: string }>
  >();
  for (const component of circuit.components) {
    const slot = component.properties?.slot;
    const name = typeof slot === 'string' && slot.trim() ? slot.trim() : 'unassigned';
    const list = groups.get(name) ?? [];
    list.push({ id: component.id, metadataId: component.metadataId });
    groups.set(name, list);
  }

  const grouped = totalParts > MAX_LISTED_PARTS;
  let body: string;
  if (!grouped) {
    body = `Parts (${totalParts}): ${circuit.components
      .map((component) => `${component.id}(${component.metadataId})`)
      .join(', ')}.`;
  } else {
    const names = [...groups.keys()].sort((a, b) => a.localeCompare(b));
    const described = names.map((name) => {
      const entries = groups.get(name)!;
      const examples = entries
        .slice(0, MAX_GROUP_EXAMPLES)
        .map((entry) => entry.id)
        .join(', ');
      return `${name}: ${entries.length} [${examples}${
        entries.length > MAX_GROUP_EXAMPLES ? ', …' : ''
      }]`;
    });
    body = `Parts: ${totalParts} in ${names.length} group${
      names.length === 1 ? '' : 's'
    } (${described.join('; ')}).`;
  }

  let text = `Boards: ${boards}. ${body} Wires: ${circuit.wires.length}.`;
  if (text.length > maxChars) {
    text = `Boards: ${boards}. Parts: ${totalParts} in ${groups.size} group${
      groups.size === 1 ? '' : 's'
    }. Wires: ${circuit.wires.length}. Call read_circuit for ids.`;
  }
  return { text, totalParts, grouped };
}
