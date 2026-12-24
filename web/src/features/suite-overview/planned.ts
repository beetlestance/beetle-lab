import { sizeLimits } from '@beetle/contracts/run-plan';
import type { TimeAndOutput } from '@beetle/contracts/run-plan';
import type { RecordingChoice } from '@beetle/contracts/recordings';
import type { RunProblem, SuiteRevision, WorkspaceSettings } from '@beetle/contracts/api';
import type { RunValues } from '../execution-request/index.js';
import { initialValues } from '../execution-request/index.js';

export interface PlannedLimit {
  readonly value: number;
  readonly from: 'you' | 'plan' | 'settings';
}
export interface PlannedLimits {
  readonly timeoutMs: PlannedLimit;
  readonly outputBytes: PlannedLimit;
  /** Why the server would refuse this start for its size, judged from the saved configuration. */
  readonly problems: readonly RunProblem[];
  /** That the chart history is expected to fill its space before the run ends. */
  readonly historyWarning: string | null;
}

/** The time and output limits the person changed: the ones the request names. */
export function namedSizes(settings: WorkspaceSettings, typed: RunValues['budget']): Partial<TimeAndOutput> {
  const unchanged = initialValues(settings).budget;
  const named: { timeoutMs?: number; outputBytes?: number } = {};
  for (const key of ['timeoutMs', 'outputBytes'] as const)
    if (typed[key] !== unchanged[key]) named[key] = Number(typed[key]);
  return named;
}

function judge(
  revision: SuiteRevision | undefined,
  settings: WorkspaceSettings,
  requested: Partial<TimeAndOutput>,
  choice: RecordingChoice,
) {
  if (!revision) return null;
  const { timeoutMs, outputBytes } = settings.effective.runDefaults.budget;
  try {
    return sizeLimits({
      config: revision.config as Record<string, unknown>,
      choice,
      requested,
      defaults: { timeoutMs: timeoutMs.value, outputBytes: outputBytes.value },
      allowed: { timeoutMs: timeoutMs.allowedRange.maximum, outputBytes: outputBytes.allowedRange.maximum },
    });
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
  choice: RecordingChoice,
): PlannedLimits {
  const requested = namedSizes(settings, typed);
  const sized = judge(revision, settings, requested, choice);
  const limit = (key: keyof TimeAndOutput, from: 'time' | 'output'): PlannedLimit => {
    const named = requested[key];
    if (named !== undefined) return { value: named, from: 'you' };
    const value = sized?.[from].value ?? settings.effective.runDefaults.budget[key].value;
    return { value, from: sized?.[from].source === 'estimated' ? 'plan' : 'settings' };
  };
  return {
    timeoutMs: limit('timeoutMs', 'time'),
    outputBytes: limit('outputBytes', 'output'),
    problems: sized?.problems ?? [],
    historyWarning: sized?.output.warning ?? null,
  };
}
