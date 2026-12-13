/**
 * Staged execution helpers: how many tool steps a turn gets, when the panel
 * should continue a plan by itself, and the prompt that starts the next
 * stage.
 */

import { currentStage, planComplete } from './buildPlan';
import type { BuildPlan } from './buildPlan';

/** Plan-driven turns get room for a stage; ordinary chat stays cheap. */
export function stepsForTurn(plan: BuildPlan | null | undefined): number {
  return plan ? 80 : 30;
}

export function shouldAutoContinue(
  plan: BuildPlan | null | undefined,
  outcome: { stopped: boolean; failed: boolean },
): boolean {
  if (!plan || planComplete(plan)) return false;
  if (outcome.stopped || outcome.failed) return false;
  return currentStage(plan) !== null;
}

export function nextStagePrompt(plan: BuildPlan): string {
  const stage = currentStage(plan);
  if (!stage) {
    return 'The build plan is complete. Report what was built and which assertion proved it.';
  }
  const index = plan.stages.findIndex((entry) => entry.id === stage.id) + 1;
  return `Continue with stage ${index}/${plan.stages.length}: ${stage.title}. Follow its steps, run the gate, and call update_plan when it is done.`;
}
