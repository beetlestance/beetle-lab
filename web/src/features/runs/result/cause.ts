import type { EngineResult } from '@beetle/contracts';
import type { Run, RunMetricOverview } from '@beetle/contracts/api';
import { formatNumber, reasonLabel } from '../../run-results/format.js';
import { engineStop, memoryFigures } from '../engine-stop.js';
import { clock } from '../live/format.js';
import type { Timeline } from '../timeline/projection.js';

/** A fact row; `code` values are recorded identifiers and render in monospace. */
export type CauseRow = { label: string; value: string; code?: boolean };
export type Cause = { lead: string; rows: CauseRow[] };

type Evidence = Pick<Timeline, 'memory' | 'exit'> | null | undefined;
type Inputs = {
  run: Pick<Run, 'state' | 'outcome' | 'reason' | 'budget' | 'startedAt'>;
  result: EngineResult | null;
  overview: RunMetricOverview | null;
  evidence: Evidence;
};

const count = (value: number) => formatNumber(value, 'integer') ?? String(value);

/**
 * Every recorded request failed and the longest one took 0 ms: no response ever arrived
 * (connection or DNS failures), so no response check had anything to evaluate.
 */
export function noResponse(overview: RunMetricOverview | null): { requests: number } | null {
  if (!overview) return null;
  const { requestCount: requests, failure, latency } = overview;
  if (requests === null || requests <= 0 || !failure || latency?.max !== 0) return null;
  return everyFailed(failure, requests) ? { requests } : null;
}

const everyFailed = (failure: { numerator: number; sampleCount: number }, requests: number) =>
  failure.numerator === requests && failure.sampleCount === requests;

/** "01:46 into the run" from the engine's stop time and the run's recorded start. */
export function stopOffset(run: Inputs['run'], result: EngineResult | null): string | null {
  const start = run.startedAt ? Date.parse(run.startedAt) : NaN;
  const stop = result ? Date.parse(result.execution.stoppedAt) : NaN;
  return Number.isFinite(start) && Number.isFinite(stop) && stop >= start ? clock(stop - start) : null;
}

function checkRow(result: EngineResult | null): CauseRow[] {
  const a = result?.requiredAssertions;
  if (!a || a.required === 0) return [];
  const parts = [`${count(a.passed)} passed`, `${count(a.failed)} failed`];
  if (a.unknown) parts.push(`${count(a.unknown)} not evaluated`);
  return [{ label: `Required checks (${count(a.required)})`, value: parts.join(', ') }];
}

function exitRows(result: EngineResult | null, evidence: Evidence): CauseRow[] {
  const exit = evidence?.exit;
  if (!exit && !result) return [];
  const code = exit ? exit.exitCode : (result?.execution.exitCode ?? null);
  const rows: CauseRow[] = [{ label: 'Exit code', value: code === null ? 'not recorded' : String(code), code: true }];
  if (exit?.oomKilled === true) rows.push({ label: 'Killed by', value: 'oom (memory limit)', code: true });
  return rows;
}

function reasonRows(run: Inputs['run'], result: EngineResult | null): CauseRow[] {
  const rows: CauseRow[] = run.reason ? [{ label: 'Run stop reason', value: run.reason, code: true }] : [];
  const execution = result?.execution;
  const engineReason = execution && execution.status !== 'completed' ? (execution.reason ?? null) : null;
  if (engineReason && engineReason !== run.reason)
    rows.push({ label: 'Engine result reason', value: engineReason, code: true });
  return rows;
}

function executionRows(run: Inputs['run'], result: EngineResult | null, evidence: Evidence): CauseRow[] {
  return [...exitRows(result, evidence), ...reasonRows(run, result)];
}

function stopCause({ run, result, evidence }: Inputs): Cause | null {
  const stop = engineStop(run, evidence);
  if (!stop) return null;
  const at = stopOffset(run, result);
  const when = at ? ` at ${at}` : '';
  const rows: CauseRow[] = [];
  if (stop.kind === 'memory') rows.push({ label: 'Memory', value: memoryFigures(stop) });
  if (at) rows.push({ label: 'Stopped', value: `${at} after the run started` });
  const lead =
    stop.kind === 'memory'
      ? `k6 ran out of memory${when} and was stopped, so thresholds could not be judged.`
      : `k6 stopped early${when}: ${stop.reason}.`;
  return { lead, rows: [...rows, ...checkRow(result), ...executionRows(run, result, evidence)] };
}

function responseCause({ run, result, overview, evidence }: Inputs): Cause | null {
  const none = noResponse(overview);
  if (!none) return null;
  const requests = count(none.requests);
  return {
    lead: `Every request failed without a response, so no check could be evaluated.`,
    rows: [
      { label: 'Requests', value: `${requests} sent, ${requests} failed` },
      { label: 'Longest request', value: '0 ms (no response was received)' },
      ...checkRow(result),
      ...executionRows(run, result, evidence),
    ],
  };
}

function unjudgedLead(run: Inputs['run'], result: EngineResult | null): string {
  const a = result?.requiredAssertions;
  if (run.state === 'errored') return `The run stopped: ${reasonLabel(run.reason) ?? 'no reason was recorded'}.`;
  if (a?.unknown)
    return `The engine did not reach a verdict: ${count(a.unknown)} of ${count(a.required)} required checks could not be evaluated.`;
  return 'The engine did not reach a verdict.';
}

/**
 * The cause of an errored or unjudged run in one line, then the recorded facts behind
 * it. Passed, failed and cancelled runs explain themselves in the headline: null.
 */
export function runCause(inputs: Inputs): Cause | null {
  const { run, result, evidence } = inputs;
  if (run.state === 'cancelled') return null;
  const stopped = stopCause(inputs);
  if (stopped) return stopped;
  if (run.state !== 'errored' && run.outcome !== 'inconclusive') return null;
  const response = responseCause(inputs);
  if (response) return response;
  return { lead: unjudgedLead(run, result), rows: [...checkRow(result), ...executionRows(run, result, evidence)] };
}
