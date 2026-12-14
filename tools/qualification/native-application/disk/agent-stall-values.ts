import assert from 'node:assert/strict';
import type { SuiteRevision } from '@beetle/contracts/api';

type Config = SuiteRevision['config'];

/**
 * The agent-stall suites against the synthetic target: `long` keeps one run active for 210 s
 * (one request a second), so the stall, the deferral window and the resume all happen while it
 * runs; `short` is the one-request run offered during the stall.
 */
export function stallSuite(source: Config, kind: 'long' | 'short'): Config {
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
      kind === 'long'
        ? { ...scenario, executor: 'constant-vus', vus: 1, duration: '210s' }
        : { ...scenario, executor: 'per-vu-iterations', vus: 1, iterations: 1, maxDuration: '10s' },
    ],
  } as Config['loadPlan'];
  config.selections = [
    {
      scenarioId: 'main',
      entries: [{ requestId: 'get', weight: 1, wait: { durationMs: kind === 'long' ? 1000 : 0, jitterMs: 0 } }],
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
 * Run states during the deferral window: the offered run never starts and the stall holds. The
 * active run is still `active` or already `finalizing`: a stale output scan stops it with
 * `artifact_incomplete` ([outputs collection](../../../../docs/system/contracts/outputs-collection.md)),
 * and its collection cannot settle on the suspended device, so it never ends while stalled.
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
/** How a run the agent stopped for a stale output scan ends once the device resumes. */
export function stoppedIncomplete(run: { state: string; reason?: string | null }): boolean {
  return run.state === 'errored' && run.reason === 'artifact_incomplete';
}
