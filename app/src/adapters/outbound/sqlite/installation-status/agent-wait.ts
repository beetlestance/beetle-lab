import type { SqlConnection } from '../connection.js';
import type { AttemptSnapshot } from '@beetle/contracts';
import type { RunQueueFacts } from '../../../../ports/installation-status.js';

type Reason = Exclude<RunQueueFacts['capacityBlockReason'], undefined>;
type AgentWait = NonNullable<AttemptSnapshot['admissionWait']>;

/** The agent's wait vocabulary in the public queue reason; concurrency is pool capacity to a reader. */
const reasons: Readonly<Record<AgentWait, Reason>> = {
  capacity_unknown: 'capacity_unknown',
  clock_rollback: 'clock_rollback',
  concurrency: 'budget_unavailable',
  isolated: 'isolated',
  earlier_attempt: 'earlier_run',
  retention_capacity: 'retention_capacity',
  budget_unavailable: 'budget_unavailable',
  output_unavailable: 'output_unavailable',
  staging_unavailable: 'staging_unavailable',
  disk_unavailable: 'disk_unavailable',
  host_busy: 'host_busy',
  cpu_unavailable: 'cpu_unavailable',
  engine_image_missing: 'engine_image_missing',
};

// SQLite extracts only the bounded advisory field; the observed snapshot stays unparsed here.
const waitSql = `SELECT CASE WHEN length(CAST(json_extract(e.snapshot_json,'$.admissionWait') AS BLOB))<=32
 THEN json_extract(e.snapshot_json,'$.admissionWait') END AS wait
 FROM runs r JOIN execution_records e ON e.attempt_id=r.active_attempt_id AND e.run_id=r.id
 WHERE r.id=? AND e.snapshot_json IS NOT NULL`;

/** Latest agent deferral observed for a dispatching run; null when none is recorded or recognised. */
export function agentWaitReason(db: SqlConnection, runId: string): Reason {
  const row = db.prepare(waitSql).get(runId) as { wait?: unknown } | undefined;
  const wait = row?.wait;
  return typeof wait === 'string' && Object.hasOwn(reasons, wait) ? reasons[wait as AgentWait] : null;
}
