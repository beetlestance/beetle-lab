import assert from 'node:assert/strict';
import type { SuiteRevision } from '@beetle/contracts/api';

type Config = SuiteRevision['config'];

/** Decision 052: how long a measured run survives without a fresh output scan. */
export const STALL_GRACE_MS = 30_000;
/** The short stall: well inside the grace, so the runs it suspends must survive it. */
export const SHORT_STALL_MS = 15_000;
/** The long stall must outlast the grace by this much before the device resumes. */
export const LONG_STALL_MIN_MS = STALL_GRACE_MS + 10_000;
/** The survivor's and the offered run's output budget; the long run keeps the 64 MiB default. */
export const SMALL_OUTPUT_BYTES = 8 * 1_048_576;

/** Output budgets on the agent when the offered run is admitted, after the long stall. */
export interface OutputLedger {
  readonly pool: number;
  readonly long: number;
  readonly survivor: number;
  readonly offered: number;
}
/**
 * Whether the offered run fits the agent's output pool beside what manual retention keeps. The long
 * run, stopped with `artifact_incomplete`, holds its whole budget; the survivor's delivered copy
 * counts at most its budget (verified bytes plus late history) until its copy release cleans it
 * (decision 057). #103's case gave all three the 64 MiB default in the 128 MiB pool, so the offered
 * run was deferred with `output_unavailable` for as long as both copies were kept.
 */
export function outputFits(ledger: OutputLedger): boolean {
  return ledger.long + ledger.survivor + ledger.offered <= ledger.pool;
}
export interface QueueSample {
  readonly waiting: string;
  readonly capacityBlockReason: string | null;
}
/** The first queue sample in which the agent deferred the run for output space, if any. */
export function outputBlocked(samples: readonly QueueSample[]): QueueSample | undefined {
  return samples.find((sample) => sample.capacityBlockReason === 'output_unavailable');
}

/**
 * The agent-stall suites against the synthetic target, one request a second: `survivor` runs 90 s,
 * alone, through the short stall and must pass; `long` then keeps one run active for 270 s, through
 * the long stall, its deferral window and the resume; `short` is the one-request run offered during
 * the long stall.
 */
export function stallSuite(source: Config, kind: 'long' | 'survivor' | 'short'): Config {
  const config = structuredClone(source);
  config.target = 'http://target:8080';
  config.secrets = [];
  config.requests = [
    {
      id: 'get',
      name: 'Owned request',
      method: 'GET',
      path: '/work',
      query: {},
      headers: {},
      assertions: [{ id: 'required', required: true, kind: 'statusEq', value: 200 }],
    },
  ];
  config.readiness = {
    path: '/ready',
    attempts: 1,
    intervalMs: 0,
    timeoutMs: 1000,
    wallBudgetMs: 1000,
    expectedStatus: 200,
    assertions: [],
  };
  const scenario = { id: 'main', name: 'Main', startTime: '0s', gracefulStop: '0s' };
  config.loadPlan = {
    ...(config.loadPlan as object),
    scenarios: [
      kind === 'short'
        ? { ...scenario, executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '10s' }
        : { ...scenario, executor: 'constant-vus', vus: 1, duration: kind === 'long' ? '270s' : '90s' },
    ],
  } as Config['loadPlan'];
  config.selections = [
    {
      scenarioId: 'main',
      entries: [{ requestId: 'get', weight: 1, wait: { durationMs: kind === 'short' ? 0 : 1000, jitterMs: 0 } }],
    },
  ] as Config['selections'];
  return config;
}

/** The agent's `/healthz` as read from the backend container: stalled, ok, or anything else. */
export function agentHealth(input: unknown): 'stalled' | 'ok' | 'other' {
  const { status, body } = (input ?? {}) as { status?: unknown; body?: unknown };
  if (body === null || typeof body !== 'object') return 'other';
  const fields = body as Record<string, unknown>;
  const stalled = { status: 'unavailable', storage: 'ready', stall: 'storage_stalled' };
  if (status === 503 && Object.entries(stalled).every(([key, value]) => fields[key] === value)) return 'stalled';
  return status === 200 && fields.status === 'ok' && !('stall' in fields) ? 'ok' : 'other';
}

export interface ContainerFacts {
  readonly status: string;
  readonly startedAt: string;
  readonly restartCount: number;
}
/** Closed facts of one `docker inspect` row: nothing exited means these never change. */
export function containerFacts(input: unknown): ContainerFacts {
  assert(input !== null && typeof input === 'object');
  const row = input as { State?: { Status?: unknown; StartedAt?: unknown }; RestartCount?: unknown };
  const status = row.State?.Status;
  const startedAt = row.State?.StartedAt;
  assert(typeof status === 'string' && typeof startedAt === 'string' && startedAt.length <= 64);
  assert(Number.isSafeInteger(row.RestartCount) && (row.RestartCount as number) >= 0);
  return { status, startedAt, restartCount: row.RestartCount as number };
}
export function unchanged(before: ContainerFacts, after: ContainerFacts): boolean {
  return (
    after.status === 'running' &&
    before.status === 'running' &&
    after.startedAt === before.startedAt &&
    after.restartCount === before.restartCount
  );
}

/** The agent's stall log events (decision 042), owners only; paths are never logged. */
export function stallEvents(logs: string): { stalled: string[]; cleared: string[] } {
  const stalled: string[] = [];
  const cleared: string[] = [];
  for (const line of logs.split('\n')) {
    const start = line.indexOf('{"component":"agent"');
    if (start < 0) continue;
    try {
      const row = JSON.parse(line.slice(start)) as { event?: unknown; owner?: unknown };
      if (typeof row.owner !== 'string' || !['staging', 'collection'].includes(row.owner)) continue;
      if (row.event === 'storage_stalled') stalled.push(row.owner);
      if (row.event === 'storage_stall_cleared') cleared.push(row.owner);
    } catch {
      // Not a JSON log line.
    }
  }
  return { stalled, cleared };
}

/**
 * Run states during the short stall, inside the grace: the survivor keeps running. A stale output
 * scan only suspends output-limit enforcement ([decision 052](../../../../docs/decisions/052-runs-survive-a-short-stall.md)).
 */
export function survivedShort(samples: readonly { survivor: string }[], ms: number): boolean {
  return (
    ms >= SHORT_STALL_MS &&
    ms < STALL_GRACE_MS - 5_000 &&
    samples.length >= 5 &&
    samples.every((sample) => sample.survivor === 'active')
  );
}
/**
 * Run states during the long stall's deferral window: the offered run never starts and the stall
 * holds. The active run is still `active` or already `finalizing`: once the stall outlasts the
 * grace, its stale output scans stop it with `artifact_incomplete`
 * ([outputs collection](../../../../docs/system/contracts/outputs-collection.md)), and its
 * collection cannot settle on the suspended device, so it never ends while stalled.
 */
export function deferralHeld(samples: readonly { active: string; offered: string; health: string }[]): boolean {
  return (
    samples.length >= 10 &&
    samples.every(
      (sample) =>
        ['active', 'finalizing'].includes(sample.active) &&
        ['queued', 'dispatching'].includes(sample.offered) &&
        sample.health === 'stalled',
    )
  );
}
/** How a run the agent stopped for a stall past the grace ends once the device resumes. */
export function stoppedIncomplete(run: { state: string; reason?: string | null }): boolean {
  return run.state === 'errored' && run.reason === 'artifact_incomplete';
}
