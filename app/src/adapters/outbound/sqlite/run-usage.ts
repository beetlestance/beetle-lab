import type { SqlConnection } from './connection.js';
import type { WorkspaceScope } from '@beetle/contracts/api';
import { HISTORY_RUNS, runUsage } from '../../../domain/settings/index.js';
import type { ResourceSample, RunUsage } from '../../../domain/settings/index.js';

const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const text = (value: unknown): string | null => (typeof value === 'string' && value.length <= 64 ? value : null);

/** How far back a suite's other hosts are looked for. */
const HOST_LOOKBACK = 20;

/**
 * The suite's last completed runs, newest first, as decision 036 sizes a parallel run
 * from them. A run stopped by its memory limit is kept so it can mark the history as
 * unrepresentative; other errored and cancelled runs say nothing about need.
 *
 * A run is sized before an agent is chosen, and one host needs more CPU than another for the
 * same load. So when a remote agent not among those last runs also ran the suite lately, its
 * newest measured use can raise (never lower) the peaks. That holds for a run held at its CPU
 * or memory limit too: what it used is still the least that host needed.
 */
export function readSuiteUsage(db: SqlConnection, scope: WorkspaceScope, suiteId: string): RunUsage[] {
  const runs = db
    .prepare(
      `SELECT r.id,r.active_attempt_id AS attempt,r.reason,json_extract(r.snapshot_json,'$.budget.cpuMillis') AS cpu,
        (SELECT a.id FROM execution_records e JOIN agents a ON a.journal_authority=e.journal_authority
          AND a.kind='remote' AND a.revoked_at IS NULL WHERE e.attempt_id=r.active_attempt_id) AS host
      FROM runs r WHERE r.organization_id=? AND r.workspace_id=? AND r.suite_id=?
        AND (r.state='finished' OR (r.state='errored' AND r.reason='memory_limit'))
      ORDER BY r.requested_at DESC,r.id DESC LIMIT ?`,
    )
    .all(scope.organizationId, scope.workspaceId, suiteId, HOST_LOOKBACK);
  const usage = (run: (typeof runs)[number]): RunUsage => {
    const budget = count(run.cpu);
    const memoryLimited = run.reason === 'memory_limit';
    if (budget === null) return { peakCpuMillis: null, peakMemoryBytes: null, representative: false };
    return runUsage(readSamples(db, String(run.attempt), String(run.id)), budget, memoryLimited);
  };
  const recent = runs.slice(0, HISTORY_RUNS);
  const seen = new Set(recent.map((run) => run.host ?? null));
  const others: RunUsage[] = [];
  for (const run of runs.slice(HISTORY_RUNS)) {
    if (seen.has(run.host ?? null)) continue;
    seen.add(run.host ?? null);
    others.push(usage(run));
  }
  return raised(recent.map(usage), others);
}
/** The other hosts' measured peaks, folded into the newest run's measured ones. */
function raised(recent: RunUsage[], others: readonly RunUsage[]): RunUsage[] {
  const [newest, ...rest] = recent;
  if (!newest) return recent;
  const peak = (key: 'peakCpuMillis' | 'peakMemoryBytes') => {
    const own = newest[key];
    if (own === null) return null;
    return Math.max(own, ...others.map((other) => other[key] ?? 0));
  };
  return [{ ...newest, peakCpuMillis: peak('peakCpuMillis'), peakMemoryBytes: peak('peakMemoryBytes') }, ...rest];
}

function readSamples(db: SqlConnection, attemptId: string, runId: string): ResourceSample[] {
  return db
    .prepare(
      `SELECT json_extract(e.canonical_json,'$.phase') AS phase,
        json_extract(e.canonical_json,'$.payload.cpuMillis') AS cpu,
        json_extract(e.canonical_json,'$.payload.peakMemoryBytes') AS memory,
        json_extract(e.canonical_json,'$.payload.lastSampleAt') AS at,
        json_extract(e.canonical_json,'$.payload.reason') AS reason
      FROM run_events e JOIN event_cursors c ON c.attempt_id=e.attempt_id AND c.generation=e.generation
      WHERE e.attempt_id=? AND e.generation=1 AND c.run_id=? AND e.seq<=c.durable_through
        AND json_extract(e.canonical_json,'$.kind')='resource.summary'
      ORDER BY e.seq`,
    )
    .all(attemptId, runId)
    .map((row) => ({
      phase: text(row.phase) ?? '',
      cpuMillis: count(row.cpu),
      peakMemoryBytes: count(row.memory),
      lastSampleAt: text(row.at),
      reason: text(row.reason),
    }));
}

/** Decision 036: the attempt's k6 target, so dispatch can compare it without the offer. */
export function insertAttemptTarget(db: SqlConnection, attemptId: string, config: unknown): void {
  const target = (config as { target?: unknown } | null)?.target;
  if (typeof target !== 'string' || target.length === 0 || target.length > 4096) return;
  db.prepare('INSERT INTO attempt_targets(attempt_id,target) VALUES(?,?)').run(attemptId, target);
}
