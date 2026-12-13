import { describe, expect, it } from 'vitest';
import { createBuildPlan } from '../ai/buildPlan';
import {
  nextStagePrompt,
  shouldAutoContinue,
  stepsForTurn,
} from '../ai/staged';

describe('staged execution', () => {
  it('runs 80 steps only when a plan exists', () => {
    expect(stepsForTurn(null)).toBe(30);
    expect(stepsForTurn(createBuildPlan('p1', 'Intersection'))).toBe(80);
  });

  it('continues only while work is pending and the turn did not fail', () => {
    const plan = createBuildPlan('p1', 'Intersection');
    expect(shouldAutoContinue(plan, { stopped: false, failed: false })).toBe(true);
    expect(shouldAutoContinue(plan, { stopped: true, failed: false })).toBe(false);
    expect(shouldAutoContinue(plan, { stopped: false, failed: true })).toBe(false);
    expect(nextStagePrompt(plan)).toContain(plan.stages[0]!.title);
  });
});
