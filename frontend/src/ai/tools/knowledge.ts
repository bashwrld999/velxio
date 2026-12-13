/**
 * Knowledge tools: the exact facts the brief does not carry. A board's pin
 * table, a component's datasheet, and the curated pages (traffic, power,
 * firmware patterns) are fetched on demand, so they cost context only when
 * the model is working on that part of the circuit.
 */

import { hasDoc, loadDoc } from '../../components/componentDocs';
import { BOARD_PINOUTS, BOARD_POWER } from '../knowledge/boardPinouts';
import { argString, fail, ok } from './types';
import type { AgentTool } from './types';
import type { BoardKind } from '../../types/board';

const pages = import.meta.glob('../knowledge/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const TOPICS: Record<string, string> = Object.fromEntries(
  Object.entries(pages).map(([path, text]) => [
    path.split('/').pop()!.replace(/\.md$/, ''),
    text,
  ]),
);

export const getBoardPinout: AgentTool = {
  name: 'get_board_pinout',
  description:
    'List a board\'s pins with Arduino numbers and capabilities (digital, PWM, analog, I2C, serial), plus its power rails. Call before choosing pins.',
  parameters: {
    type: 'object',
    properties: {
      board_kind: { type: 'string', description: 'e.g. arduino-mega or arduino-uno' },
    },
    required: ['board_kind'],
    additionalProperties: false,
  },
  async run(args) {
    const kind = argString(args, 'board_kind') as BoardKind | null;
    if (!kind) return fail('board_kind is required.');
    const pins = BOARD_PINOUTS[kind];
    if (!pins) {
      return fail(
        `No pin table for "${kind}". Known boards: ${Object.keys(BOARD_PINOUTS).join(', ')}.`,
      );
    }
    return ok(
      JSON.stringify({
        board_kind: kind,
        pins,
        power: BOARD_POWER[kind] ?? [],
      }),
      `${pins.length} pins for ${kind}`,
    );
  },
};

export const getComponentDocs: AgentTool = {
  name: 'get_component_docs',
  description:
    'Read the wiring notes and pin roles for a part from the shipped datasheets.',
  parameters: {
    type: 'object',
    properties: {
      component_id: { type: 'string', description: 'Metadata id, e.g. led or lcd1602-i2c' },
    },
    required: ['component_id'],
    additionalProperties: false,
  },
  async run(args) {
    const id = argString(args, 'component_id');
    if (!id) return fail('component_id is required.');
    if (!hasDoc(id)) {
      return fail(`No datasheet for "${id}". Call search_components for the right id.`);
    }
    const doc = await loadDoc(id);
    if (!doc) return fail(`Could not load the datasheet for "${id}".`);
    return ok(
      JSON.stringify({ component_id: id, markdown: doc.body }),
      `datasheet for ${id}`,
    );
  },
};

export const getKnowledge: AgentTool = {
  name: 'get_knowledge',
  description:
    'Read a curated page: traffic (the intersection assignment, phases, matrix), power, design-circuit, write-firmware or verify-build.',
  parameters: {
    type: 'object',
    properties: {
      topic: {
        type: 'string',
        description: 'traffic, power, design-circuit, write-firmware or verify-build',
      },
    },
    required: ['topic'],
    additionalProperties: false,
  },
  async run(args) {
    const topic = argString(args, 'topic');
    if (!topic) return fail('topic is required.');
    const text = TOPICS[topic];
    if (!text) {
      return fail(
        `Unknown topic "${topic}". Known topics: ${Object.keys(TOPICS).join(', ')}.`,
      );
    }
    return ok(JSON.stringify({ topic, markdown: text }), `knowledge: ${topic}`);
  },
};
