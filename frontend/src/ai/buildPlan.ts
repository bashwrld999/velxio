/**
 * The per-project build plan: stages, their state, the pin map and the
 * slot map. It lives beside the chat (not inside it) so New, Compact and a
 * reload all resume the same build.
 */

import { storageRead, storageRemove, storageWrite } from './storage';

export const PLAN_KEY_PREFIX = 'velxio.ai.plan.';

export type PlanStageStatus = 'pending' | 'active' | 'done' | 'failed';

export interface PlanStage {
  id: string;
  title: string;
  status: PlanStageStatus;
  attempts: number;
  note?: string;
}

export interface BuildPlan {
  projectId: string;
  title: string;
  stages: PlanStage[];
  /** Signal label → board pin label. */
  pinMap: Record<string, string>;
  /** Component ref/id → scene slot name. */
  slots: Record<string, string>;
  updatedAt: number;
}

export const INTERSECTION_STAGES: ReadonlyArray<{ id: string; title: string }> = [
  { id: 'layout', title: 'Skeleton and layout' },
  { id: 'traffic', title: 'Vehicle and pedestrian behaviour' },
  { id: 'display', title: 'LCD countdown and buzzers' },
  { id: 'night', title: 'Night mode' },
  { id: 'rtw', title: 'RTW priority' },
  { id: 'arrows', title: 'Turn arrows and conflict matrix' },
  { id: 'bus', title: 'Bus signal' },
  { id: 'tram', title: 'Tram and railroad crossing' },
];

export function planKey(projectId: string): string {
  return `${PLAN_KEY_PREFIX}${projectId}.v1`;
}

export function createBuildPlan(
  projectId: string,
  title: string,
  stages: ReadonlyArray<{ id: string; title: string }> = INTERSECTION_STAGES,
): BuildPlan {
  return {
    projectId,
    title,
    stages: stages.map((stage) => ({
      id: stage.id,
      title: stage.title,
      status: 'pending',
      attempts: 0,
    })),
    pinMap: {},
    slots: {},
    updatedAt: Date.now(),
  };
}

function isPlan(value: unknown): value is BuildPlan {
  if (!value || typeof value !== 'object') return false;
  const plan = value as Partial<BuildPlan>;
  return (
    typeof plan.projectId === 'string' &&
    typeof plan.title === 'string' &&
    Array.isArray(plan.stages) &&
    typeof plan.pinMap === 'object' &&
    plan.pinMap !== null
  );
}

export function loadBuildPlan(projectId: string): BuildPlan | null {
  const raw = storageRead(planKey(projectId));
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlan(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveBuildPlan(plan: BuildPlan): void {
  storageWrite(
    planKey(plan.projectId),
    JSON.stringify({ ...plan, updatedAt: Date.now() }),
  );
}

export function clearBuildPlan(projectId: string): void {
  storageRemove(planKey(projectId));
}

export function updateStage(
  plan: BuildPlan,
  stageId: string,
  patch: Partial<Pick<PlanStage, 'status' | 'note' | 'attempts'>>,
): BuildPlan {
  return {
    ...plan,
    stages: plan.stages.map((stage) =>
      stage.id === stageId ? { ...stage, ...patch } : stage,
    ),
    updatedAt: Date.now(),
  };
}

export function currentStage(plan: BuildPlan): PlanStage | null {
  return (
    plan.stages.find((stage) => stage.status === 'active') ??
    plan.stages.find((stage) => stage.status === 'pending') ??
    null
  );
}

export function planComplete(plan: BuildPlan): boolean {
  return plan.stages.every((stage) => stage.status === 'done');
}

export function recordStageAttempt(
  plan: BuildPlan,
  stageId: string,
): BuildPlan {
  const stage = plan.stages.find((entry) => entry.id === stageId);
  if (!stage) return plan;
  return updateStage(plan, stageId, { attempts: stage.attempts + 1 });
}

export function stageExhausted(
  plan: BuildPlan,
  stageId: string,
  maxAttempts = 3,
): boolean {
  const stage = plan.stages.find((entry) => entry.id === stageId);
  return stage !== undefined && stage.attempts >= maxAttempts;
}

export function planSummary(plan: BuildPlan): string {
  const done = plan.stages.filter((stage) => stage.status === 'done').length;
  const failed = plan.stages.filter((stage) => stage.status === 'failed');
  const next = currentStage(plan);
  const failure =
    failed.length > 0
      ? ` Failed: ${failed.map((stage) => stage.title).join(', ')}.`
      : '';
  if (!next) return `Build ${done}/${plan.stages.length} complete.${failure}`;
  return `Build ${done}/${plan.stages.length} complete. Next: ${next.id} (${next.title}).${failure}`;
}
