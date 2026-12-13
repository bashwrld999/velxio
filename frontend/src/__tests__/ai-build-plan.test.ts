import * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createBuildPlan,
  loadBuildPlan,
  planComplete,
  planSummary,
  recordStageAttempt,
  saveBuildPlan,
  stageExhausted,
  updateStage,
} from '../ai/buildPlan';
import { resetMemoryStorage } from '../ai/storage';
import { planPins } from '../ai/tools/plan';

beforeEach(() => resetMemoryStorage());

describe('build plan', () => {
  it('round-trips through storage and advances stages', () => {
    const plan = createBuildPlan('p1', 'Intersection');
    saveBuildPlan(plan);
    expect(loadBuildPlan('p1')?.title).toBe('Intersection');
    const next = updateStage(plan, plan.stages[0]!.id, { status: 'done' });
    expect(planSummary(next)).toContain('1/8');
    expect(planSummary(next)).toContain('traffic');
    expect(planComplete(next)).toBe(false);
  });

  it('stops a stage after three attempts', () => {
    let plan = createBuildPlan('p1', 'Intersection');
    const id = plan.stages[0]!.id;
    plan = recordStageAttempt(
      recordStageAttempt(recordStageAttempt(plan, id), id),
      id,
    );
    expect(stageExhausted(plan, id)).toBe(true);
  });
});

describe('plan_pins', () => {
  const ctx = { doc: new Y.Doc(), groupId: 'g1', projectId: 'p1' };

  it('saves the allocated pin map on the project plan', async () => {
    const requests = [
      ...Array.from({ length: 49 }, (_, i) => ({ label: `led${i}` })),
      ...Array.from({ length: 10 }, (_, i) => ({ label: `btn${i}` })),
      { label: 'buzzer-ns' },
      { label: 'buzzer-wo' },
      { label: 'lcd-sda', capability: 'i2c-sda' as const },
      { label: 'lcd-scl', capability: 'i2c-scl' as const },
    ];
    const result = await planPins.run(
      { board_kind: 'arduino-mega', requests },
      ctx,
    );
    expect(result.ok).toBe(true);
    expect(Object.keys(loadBuildPlan('p1')!.pinMap)).toHaveLength(63);
  });
});

describe('plan_pins scope', () => {
  const ctx = { doc: new Y.Doc(), groupId: 'g1', projectId: 'p2' };

  it('does not assume the course assignment for a plain build', async () => {
    await planPins.run(
      {
        board_kind: 'arduino-uno',
        requests: [{ label: 'led1' }],
      },
      ctx,
    );
    const plan = loadBuildPlan('p2')!;
    expect(plan.stages.map((stage) => stage.id)).toEqual(['build']);
  });

  it('uses the stages the caller names', async () => {
    await planPins.run(
      {
        board_kind: 'arduino-uno',
        requests: [{ label: 'led1' }],
        stages: [
          { id: 'layout', title: 'Layout' },
          { id: 'code', title: 'Firmware' },
        ],
      },
      { ...ctx, projectId: 'p3' },
    );
    const plan = loadBuildPlan('p3')!;
    expect(plan.stages.map((stage) => stage.id)).toEqual(['layout', 'code']);
  });
});
