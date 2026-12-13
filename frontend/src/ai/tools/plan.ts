/**
 * Plan tools: allocate pins for a build and keep the result on the plan the
 * panel resumes from.
 */

import {
  createBuildPlan,
  loadBuildPlan,
  saveBuildPlan,
} from '../buildPlan';
import { allocatePins } from '../pins';
import { argString, fail, ok } from './types';
import type { AgentTool } from './types';
import type { BoardKind } from '../../types/board';

export const planPins: AgentTool = {
  name: 'plan_pins',
  description:
    'Allocate a board pin to each requested signal and save the map on the project build plan. Call before a multi-part build so the firmware and the wiring agree.',
  parameters: {
    type: 'object',
    properties: {
      board_kind: { type: 'string', description: 'e.g. arduino-mega' },
      requests: {
        type: 'array',
        description: 'One entry per signal to place.',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'Signal name, e.g. vehicle-n-green' },
            capability: {
              type: 'string',
              description: 'digital, pwm, analog, i2c-sda or i2c-scl',
            },
            avoid: {
              type: 'array',
              items: { type: 'string' },
              description: 'Pin labels this signal must not take',
            },
          },
          required: ['label'],
          additionalProperties: false,
        },
      },
    },
    required: ['board_kind', 'requests'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const boardKind = argString(args, 'board_kind') as BoardKind | null;
    if (!boardKind) return fail('board_kind is required.');
    const raw = (args as { requests?: unknown }).requests;
    if (!Array.isArray(raw) || raw.length === 0) {
      return fail('requests must contain at least one signal.');
    }
    const requests = raw.map((entry) => {
      const value = entry as {
        label?: unknown;
        capability?: unknown;
        avoid?: unknown;
      };
      return {
        label: String(value.label ?? '').trim(),
        capability: value.capability as never,
        avoid: Array.isArray(value.avoid)
          ? value.avoid.map((pin) => String(pin))
          : undefined,
      };
    });
    if (requests.some((request) => !request.label)) {
      return fail('Every request needs a label.');
    }

    const projectId = ctx.projectId;
    const plan =
      loadBuildPlan(projectId) ?? createBuildPlan(projectId, 'Build plan');
    const { assignments, unassigned } = allocatePins(boardKind, requests);
    plan.pinMap = {
      ...plan.pinMap,
      ...Object.fromEntries(assignments.map(({ label, pin }) => [label, pin])),
    };
    saveBuildPlan(plan);

    return ok(
      JSON.stringify({
        board_kind: boardKind,
        assignments,
        unassigned: unassigned.map((request) => request.label),
      }),
      `allocated ${assignments.length} pins`,
    );
  },
};
