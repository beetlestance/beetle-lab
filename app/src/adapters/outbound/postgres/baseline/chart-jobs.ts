import { globMatch } from '../dialect.js';
import { CHART_JOB_REASONS } from '../../../../ports/chart-jobs.js';

const uuid = (column: string) => `length(${column})=36 AND ${globMatch(column, '*[^0-9a-f-]*', true)}`;
const reasons = CHART_JOB_REASONS.map((reason) => `'${reason}'`).join(',');

/**
 * Domain (c), stopped-run chart jobs (decisions 065 and 073, SQLite migration 058): the queue and
 * result of the chart worker, one row per attempt, removed with its attempt. Step 58 reuses it.
 */
export const chartJobsSql = `
CREATE TABLE execution_stopped_chart_jobs (
 attempt_id text PRIMARY KEY CHECK(${uuid('attempt_id')}) REFERENCES attempts(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
 run_id text NOT NULL CHECK(${uuid('run_id')}),
 organization_id text NOT NULL CHECK(${uuid('organization_id')}),
 workspace_id text NOT NULL CHECK(${uuid('workspace_id')}),
 intent_digest text NOT NULL CHECK(length(intent_digest)=64 AND ${globMatch('intent_digest', '*[^0-9a-f]*', true)}),
 journal_authority text NOT NULL CHECK(${uuid('journal_authority')}),
 path text NOT NULL CHECK(path IN ('source','absence')),
 state text NOT NULL CHECK(state IN ('queued','running','done','failed')),
 reason text CHECK(reason IS NULL OR reason IN (${reasons})),
 hold_json text CHECK(hold_json IS NULL OR length(convert_to(hold_json,'UTF8'))<=32768),
 hold_expires_ms bigint,
 queued_at text NOT NULL CHECK(length(queued_at)=24),
 started_at text CHECK(started_at IS NULL OR length(started_at)=24),
 finished_at text CHECK(finished_at IS NULL OR length(finished_at)=24),
 history_json text CHECK(history_json IS NULL OR length(convert_to(history_json,'UTF8')) BETWEEN 1 AND 2097152),
 history_digest text CHECK(history_digest IS NULL OR (length(history_digest)=64 AND ${globMatch('history_digest', '*[^0-9a-f]*', true)})),
 CHECK((state='failed')=(reason IS NOT NULL)),
 CHECK((state='done')=(history_json IS NOT NULL AND history_digest IS NOT NULL)),
 CHECK(state NOT IN ('queued','running') OR hold_json IS NOT NULL));
CREATE INDEX chart_jobs_queue ON execution_stopped_chart_jobs(state,queued_at,attempt_id);
`;
