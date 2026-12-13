/**
 * Plan tools: allocate pins for a build and keep the result on the plan the
 * panel resumes from.
 */

import {
  createBuildPlan,
  loadBuildPlan,
  planSummary,
  saveBuildPlan,
  updateStage,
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
      stages: {
        type: 'array',
        description:
          'Optional build stages. Omit for a single "build" stage; the course assignment passes its own eight stages only when the user asks for the assignment.',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
          },
          required: ['id', 'title'],
          additionalProperties: false,
        },
      },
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
    const rawStages = (args as { stages?: unknown }).stages;
    const stages = Array.isArray(rawStages)
      ? rawStages
          .map((entry) => {
            const value = entry as { id?: unknown; title?: unknown };
            return { id: String(value.id ?? '').trim(), title: String(value.title ?? '').trim() };
          })
          .filter((stage) => stage.id && stage.title)
      : [];
    const plan =
      loadBuildPlan(projectId) ??
      createBuildPlan(
        projectId,
        'Build plan',
        stages.length > 0 ? stages : [{ id: 'build', title: 'Build' }],
      );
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

export const updatePlan: AgentTool = {
  name: 'update_plan',
  description:
    'Mark a build-plan stage active, done or failed and save the plan. Call at each stage boundary so the next turn resumes in the right place.',
  parameters: {
    type: 'object',
    properties: {
      stage_id: { type: 'string', description: 'Stage id, e.g. layout or traffic' },
      status: { type: 'string', description: 'active, done or failed' },
      note: { type: 'string', description: 'Optional short note' },
    },
    required: ['stage_id', 'status'],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const stageId = argString(args, 'stage_id');
    const status = argString(args, 'status');
    if (!stageId) return fail('stage_id is required.');
    if (status !== 'active' && status !== 'done' && status !== 'failed') {
      return fail('status must be active, done or failed.');
    }
    const plan = loadBuildPlan(ctx.projectId);
    if (!plan) return fail('There is no build plan for this project.');
    let next = updateStage(plan, stageId, {
      status,
      note: argString(args, 'note') ?? undefined,
    });
    if (status === 'done') {
      const pending = next.stages.find((stage) => stage.status === 'pending');
      if (pending) next = updateStage(next, pending.id, { status: 'active' });
    }
    saveBuildPlan(next);
    return ok(
      JSON.stringify({
        plan: planSummary(next),
        stages: next.stages.map((stage) => ({
          id: stage.id,
          status: stage.status,
          attempts: stage.attempts,
        })),
      }),
      `stage ${stageId} ${status}`,
    );
  },
};
