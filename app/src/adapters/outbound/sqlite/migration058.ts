import { LIVE_HISTORY_BYTES } from '@beetle/contracts/api';
import { CHART_JOB_REASONS } from '../../../ports/chart-jobs.js';

const uuid = (column: string) =>
  `typeof(${column})='text' AND length(${column})=36 AND ${column} NOT GLOB '*[^0-9a-f-]*'`;
const time = (column: string) => `${column} IS NULL OR (typeof(${column})='text' AND length(${column})=24)`;
const reasons = CHART_JOB_REASONS.map((reason) => `'${reason}'`).join(',');

/**
 * Decisions 065 and 073: one row per stopped attempt whose chart the worker rebuilds. The job
 * queues in the finalisation transaction, runs alone, and ends `done` with the history it built or
 * `failed` with one reason. The row follows its attempt (`ON DELETE CASCADE`) and is never
 * charged: the raw files stay on the agent and only the finished history (at most 2 MiB) lands here.
 * Metadata migration 058.
 */
export const migration058 = `
CREATE TABLE execution_stopped_chart_jobs (
 attempt_id TEXT PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE CHECK(${uuid('attempt_id')}),
 run_id TEXT NOT NULL CHECK(${uuid('run_id')}),
 organization_id TEXT NOT NULL CHECK(${uuid('organization_id')}),
 workspace_id TEXT NOT NULL CHECK(${uuid('workspace_id')}),
 intent_digest TEXT NOT NULL CHECK(length(intent_digest)=64 AND intent_digest NOT GLOB '*[^0-9a-f]*'),
 journal_authority TEXT NOT NULL CHECK(${uuid('journal_authority')}),
 path TEXT NOT NULL CHECK(path IN ('source','absence')),
 state TEXT NOT NULL CHECK(state IN ('queued','running','done','failed')),
 reason TEXT CHECK(reason IS NULL OR reason IN (${reasons})),
 hold_json TEXT CHECK(hold_json IS NULL OR (json_valid(hold_json) AND length(CAST(hold_json AS BLOB))<=32768)),
 hold_expires_ms INTEGER CHECK(hold_expires_ms IS NULL OR typeof(hold_expires_ms)='integer'),
 queued_at TEXT NOT NULL CHECK(typeof(queued_at)='text' AND length(queued_at)=24),
 started_at TEXT CHECK(${time('started_at')}),
 finished_at TEXT CHECK(${time('finished_at')}),
 history_json TEXT CHECK(history_json IS NULL OR (json_valid(history_json)
  AND length(CAST(history_json AS BLOB)) BETWEEN 1 AND ${LIVE_HISTORY_BYTES})),
 history_digest TEXT CHECK(history_digest IS NULL OR (length(history_digest)=64 AND history_digest NOT GLOB '*[^0-9a-f]*')),
 CHECK((state='failed')=(reason IS NOT NULL)),
 CHECK((state='done')=(history_json IS NOT NULL AND history_digest IS NOT NULL)),
 CHECK(state NOT IN ('queued','running') OR hold_json IS NOT NULL));
CREATE INDEX chart_jobs_queue ON execution_stopped_chart_jobs(state,queued_at,attempt_id);
PRAGMA user_version=58;
`;
