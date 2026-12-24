import type { SqlConnection } from './connection.js';
import type { WorkspaceScope } from '@beetle/contracts/api';
import { HISTORY_RUNS, runUsage } from '../../../domain/settings/index.js';
import type { ResourceSample, RunUsage } from '../../../domain/settings/index.js';

const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const text = (value: unknown): string | null => (typeof value === 'string' && value.length <= 64 ? value : null);

/**
 * The suite's last completed runs, newest first, as decision 036 sizes a parallel run
 * from them. A run stopped by its memory limit is kept so it can mark the history as
 * unrepresentative; other errored and cancelled runs say nothing about need.
 */
export function readSuiteUsage(
  db: SqlConnection,
  scope: WorkspaceScope,
  suiteId: string,
  /** Decision 036, amended: an environment's runs are sized from that environment's runs only. */
  environmentId: string | null,
): RunUsage[] {
  const runs = db
    .prepare(
      `SELECT id,active_attempt_id AS attempt,revision_id AS revision,reason,json_extract(snapshot_json,'$.budget.cpuMillis') AS cpu
      FROM runs WHERE organization_id=? AND workspace_id=? AND suite_id=?
        AND coalesce(environment_id,'')=?
        AND (state='finished' OR (state='errored' AND reason='memory_limit'))
      ORDER BY requested_at DESC,id DESC LIMIT ?`,
    )
    .all(scope.organizationId, scope.workspaceId, suiteId, environmentId ?? '', HISTORY_RUNS);
  return runs.map((run) => {
    const budget = count(run.cpu);
    const memoryLimited = run.reason === 'memory_limit';
    if (budget === null) return { peakCpuMillis: null, peakMemoryBytes: null, representative: false };
    const usage = runUsage(readSamples(db, String(run.attempt), String(run.id)), budget, memoryLimited);
    return { ...usage, revisionId: String(run.revision) };
  });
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
