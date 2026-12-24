import { estimatePlan, planNeeds } from '@beetle/contracts/run-plan';
import type { PlanEstimate } from '@beetle/contracts/run-plan';
import type { SuiteRevision, WorkspaceSettings } from '@beetle/contracts/api';
import type { RunValues } from '../execution-request/index.js';
import { initialValues } from '../execution-request/index.js';

export interface PlannedLimit {
  readonly value: number;
  readonly from: 'you' | 'plan' | 'settings';
}
export interface PlannedLimits {
  readonly timeoutMs: PlannedLimit;
  readonly outputBytes: PlannedLimit;
}

function estimate(revision: SuiteRevision | undefined): PlanEstimate | null {
  if (!revision) return null;
  const config = revision.config as Record<string, unknown>;
  try {
    return estimatePlan(planNeeds(config), config.targetSampling !== undefined);
  } catch {
    // A configuration the estimate cannot read is judged by the server when the run starts.
    return null;
  }
}

/** What the server will reserve for time and output: a typed value as it is, else the default grown for the plan. */
export function plannedLimits(
  revision: SuiteRevision | undefined,
  settings: WorkspaceSettings,
  typed: RunValues['budget'],
): PlannedLimits {
  const plan = estimate(revision);
  const unchanged = initialValues(settings).budget;
  const limit = (key: 'timeoutMs' | 'outputBytes'): PlannedLimit => {
    if (typed[key] !== unchanged[key]) return { value: Number(typed[key]), from: 'you' };
    const leaf = settings.effective.runDefaults.budget[key];
    const needed = Math.min(plan?.[key] ?? 0, leaf.allowedRange.maximum);
    return needed > leaf.value ? { value: needed, from: 'plan' } : { value: leaf.value, from: 'settings' };
  };
  return { timeoutMs: limit('timeoutMs'), outputBytes: limit('outputBytes') };
}
