import { globMatch } from '../dialect.js';
import { frameFences, refuse } from './common.js';

/**
 * Domain (c), set-aside attempts (decision 064, SQLite migration 054): one row per attempt whose
 * stored records failed a per-attempt integrity check, naming its Run and scope, the closed reason,
 * the lane that found it and when. Written once, never changed or deleted; no retention or
 * settlement frame may write it. No FK: the row is self-contained and no purge reaches the attempt.
 */
const TABLE = 'attempt_set_asides';
const uuid = (column: string) => `length(${column})=36 AND ${globMatch(column, '*[^0-9a-f-]*', true)}`;

const tables = `
CREATE TABLE ${TABLE} (
 attempt_id text PRIMARY KEY CHECK(${uuid('attempt_id')}),
 run_id text NOT NULL CHECK(${uuid('run_id')}),
 organization_id text NOT NULL CHECK(${uuid('organization_id')}),
 workspace_id text NOT NULL CHECK(${uuid('workspace_id')}),
 reason text NOT NULL CHECK(reason IN ('event_history_mismatch','copy_release_mismatch','output_mismatch',
  'absence_mismatch','charge_mismatch','deletion_mismatch')),
 lane text NOT NULL CHECK(lane IN ('copy_release','retirement','reclaim','deletion','settlement')),
 set_aside_at text NOT NULL CHECK(length(set_aside_at)=24));
CREATE INDEX attempt_set_aside_run ON ${TABLE}(organization_id,workspace_id,run_id);
`;

export const setAsidesSql =
  tables +
  refuse('attempt_set_aside_update', 'BEFORE UPDATE', TABLE, 'immutable set-aside attempt') +
  refuse('attempt_set_aside_retained', 'BEFORE DELETE', TABLE, 'retained set-aside attempt') +
  frameFences(TABLE);
