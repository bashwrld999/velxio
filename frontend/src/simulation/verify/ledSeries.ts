/**
 * "An LED with no resistance in its current loop" — the rule the gallery
 * tolerates but the AI must not ship.
 *
 * The check runs on the net graph the netlist builder already produces: a
 * node per net, an edge per conductive two-terminal part, plus the board's
 * pin-to-ground return and the main supply rail. For each plain LED (the
 * `led` part, not a module), removing the LED's own edge, a resistor
 * anywhere on a path from its anode net to its cathode net proves the
 * loop is limited. No such path means the LED is wired straight across a
 * source and would burn.
 *
 * Exemptions: LED modules (`led-bar-graph`, NeoPixel, …) carry their own
 * drivers and are not two-terminal; parts without both A and C are ignored.
 */

import { buildNetlist } from '../spice/NetlistBuilder';
import type { BuildNetlistInput } from '../spice/types';
import type { CircuitWarning } from './circuitVerifier';

interface Edge {
  to: string;
  /** This edge is a resistor (not just a conductor). */
  resistor: boolean;
  /** Component that owns the edge, so the LED under test can be skipped. */
  owner: string;
}

/** Parts that can carry the LED's DC loop. A capacitor blocks it. */
function isConductive(metadataId: string): boolean {
  return (
    metadataId === 'resistor' ||
    metadataId.startsWith('resistor-') ||
    metadataId === 'led' ||
    metadataId === 'diode' ||
    metadataId === 'switch' ||
    metadataId === 'pushbutton' ||
    metadataId.startsWith('battery')
  );
}

function isResistorPart(metadataId: string): boolean {
  return metadataId === 'resistor' || metadataId.startsWith('resistor-');
}

/** A part that drives a circuit: its output net closes to ground. */
function isSourcePart(metadataId: string): boolean {
  return (
    metadataId.startsWith('battery') ||
    metadataId === 'signal-generator' ||
    metadataId === 'power-supply' ||
    metadataId === 'dc-source' ||
    metadataId === 'voltage-source'
  );
}

/**
 * Report every plain LED whose A→C loop has no resistor anywhere.
 *
 * Returns an empty list when the netlist cannot be built (the verifier's
 * other rules already report the unbuildable circuit) or when there is
 * nothing to inspect.
 */
export function ledSeriesFindings(input: BuildNetlistInput): CircuitWarning[] {
  let pinNetMap: Map<string, string>;
  try {
    pinNetMap = buildNetlist(input).pinNetMap;
  } catch {
    return [];
  }
  if (pinNetMap.size === 0) return [];

  const netsOf = (componentId: string): string[] => {
    const nets = new Set<string>();
    const prefix = `${componentId}:`;
    for (const [key, net] of pinNetMap) {
      if (key.startsWith(prefix)) nets.add(net);
    }
    return [...nets];
  };

  const graph = new Map<string, Edge[]>();
  const addEdge = (from: string, to: string, resistor: boolean, owner: string) => {
    if (from === to) return;
    const list = graph.get(from) ?? [];
    list.push({ to, resistor, owner });
    graph.set(from, list);
  };

  // The parts that can conduct the loop.
  for (const component of input.components) {
    if (!isConductive(component.metadataId)) continue;
    const nets = netsOf(component.id);
    if (nets.length !== 2) continue;
    const resistor = isResistorPart(component.metadataId);
    addEdge(nets[0]!, nets[1]!, resistor, component.id);
    addEdge(nets[1]!, nets[0]!, resistor, component.id);
  }

  // The board's own return: a pin's source closes through ground, which is
  // what makes a pin → LED → GND loop a loop at all.
  const sourceNets = new Set<string>(['0', 'vcc_rail']);
  for (const board of input.boards) {
    for (const pinName of Object.keys(board.pins)) {
      const net = pinNetMap.get(`${board.id}:${pinName}`);
      if (!net) continue;
      sourceNets.add(net);
      addEdge(net, '0', false, `board:${board.id}`);
      addEdge('0', net, false, `board:${board.id}`);
    }
  }
  // A generator or battery is the source its own loop closes through.
  for (const component of input.components) {
    if (!isSourcePart(component.metadataId)) continue;
    for (const net of netsOf(component.id)) {
      sourceNets.add(net);
      if (net === '0') continue;
      addEdge(net, '0', false, `source:${component.id}`);
      addEdge('0', net, false, `source:${component.id}`);
    }
  }
  // The supply rail itself returns to ground.
  addEdge('vcc_rail', '0', false, 'rail');
  addEdge('0', 'vcc_rail', false, 'rail');

  /** Every net reachable from a source without crossing `skip`'s edge. */
  const reachableWithout = (skip: string): Set<string> => {
    const reached = new Set<string>(sourceNets);
    const queue = [...sourceNets];
    while (queue.length > 0) {
      const net = queue.shift()!;
      for (const edge of graph.get(net) ?? []) {
        if (edge.owner === skip || reached.has(edge.to)) continue;
        reached.add(edge.to);
        queue.push(edge.to);
      }
    }
    return reached;
  };

  const findings: CircuitWarning[] = [];
  for (const component of input.components) {
    if (component.metadataId !== 'led') continue;
    const anode = pinNetMap.get(`${component.id}:A`);
    const cathode = pinNetMap.get(`${component.id}:C`);
    if (!anode || !cathode || anode === cathode) continue;

    // A net driven by a gate, transistor or module is outside this graph's
    // model of a source; skip the LED rather than flag a circuit the
    // verifier's other rules already cover.
    const reachable = reachableWithout(component.id);
    if (!reachable.has(anode) || !reachable.has(cathode)) continue;

    // BFS over (net, crossed-a-resistor) with the LED's own edge removed.
    const seen = new Set<string>();
    const queue: Array<{ net: string; resistor: boolean }> = [
      { net: anode, resistor: false },
    ];
    let limited = false;
    while (queue.length > 0) {
      const { net, resistor } = queue.shift()!;
      if (net === cathode && resistor) {
        limited = true;
        break;
      }
      for (const edge of graph.get(net) ?? []) {
        if (edge.owner === component.id) continue;
        const next = { net: edge.to, resistor: resistor || edge.resistor };
        const key = `${next.net}|${next.resistor ? 1 : 0}`;
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push(next);
      }
    }

    if (!limited) {
      findings.push({
        severity: 'error',
        code: 'led-no-resistor',
        componentId: component.id,
        message: `LED ${component.id} has no series resistor: its A/C loop has no resistance. Add a resistor (220–470 Ω) in series.`,
      });
    }
  }

  return findings;
}
