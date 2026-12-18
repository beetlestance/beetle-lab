import { globMatch } from '../dialect.js';
import { frameFences, refuse, row } from './common.js';
import { abortIf, triggerFunction } from './phases.js';

/**
 * Domain (c), set-aside attempts (decision 064, SQLite migration 054): one row per attempt whose
 * stored records failed a per-attempt integrity check, naming its Run and scope, the closed reason,
 * the lane that found it and when. Never changed; no retention or settlement frame may write it.
 * No FK: the row is self-contained and no purge reaches the attempt.
 *
 * Clearances (SQLite migration 057): one permanent row per cleared marker, naming it exactly. A
 * clearance needs its marker, and the marker may be deleted only once its clearance exists (the
 * repair frame). Both checks read the other table, so they are functions.
 */
const TABLE = 'attempt_set_asides';
const CLEARANCES = 'attempt_set_aside_clearances';
const uuid = (column: string) => `length(${column})=36 AND ${globMatch(column, '*[^0-9a-f-]*', true)}`;
const REASONS = `('event_history_mismatch','copy_release_mismatch','output_mismatch',
  'absence_mismatch','charge_mismatch','deletion_mismatch')`;
const LANES = `('copy_release','retirement','reclaim','deletion','settlement')`;

const tables = `
CREATE TABLE ${TABLE} (
 attempt_id text PRIMARY KEY CHECK(${uuid('attempt_id')}),
 run_id text NOT NULL CHECK(${uuid('run_id')}),
 organization_id text NOT NULL CHECK(${uuid('organization_id')}),
 workspace_id text NOT NULL CHECK(${uuid('workspace_id')}),
 reason text NOT NULL CHECK(reason IN ${REASONS}),
 lane text NOT NULL CHECK(lane IN ${LANES}),
 set_aside_at text NOT NULL CHECK(length(set_aside_at)=24));
CREATE INDEX attempt_set_aside_run ON ${TABLE}(organization_id,workspace_id,run_id);
`;

/** The clearance table, its two cross-table checks and its own refusals; migration step 57 reuses it. */
const clearanceTable = `
CREATE TABLE ${CLEARANCES} (
 request_id text PRIMARY KEY CHECK(${uuid('request_id')}),
 attempt_id text NOT NULL CHECK(${uuid('attempt_id')}),
 run_id text NOT NULL CHECK(${uuid('run_id')}),
 organization_id text NOT NULL CHECK(${uuid('organization_id')}),
 workspace_id text NOT NULL CHECK(${uuid('workspace_id')}),
 reason text NOT NULL CHECK(reason IN ${REASONS}),
 lane text NOT NULL CHECK(lane IN ${LANES}),
 set_aside_at text NOT NULL CHECK(length(set_aside_at)=24),
 cleared_at text NOT NULL CHECK(length(cleared_at)=24),
 actor text NOT NULL CHECK(actor IN ('owner_session')));
CREATE UNIQUE INDEX attempt_set_aside_clearance_marker ON ${CLEARANCES}(attempt_id,set_aside_at);
`;
const same = (record: string, other: string) =>
  ['attempt_id', 'run_id', 'organization_id', 'workspace_id', 'reason', 'lane', 'set_aside_at']
    .map((column) => `${other}.${column}=${record}.${column}`)
    .join(' AND ');
const markerDelete = `CREATE FUNCTION attempt_set_aside_retained() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM ${CLEARANCES} c WHERE ${same('OLD', 'c')})
 THEN PERFORM beetle_abort('retained set-aside attempt'); END IF;
 RETURN OLD; END $$;
`;
const clearanceInsert = triggerFunction(
  'attempt_set_aside_clearance_insert',
  abortIf(`NOT EXISTS(SELECT 1 FROM ${TABLE} s WHERE ${same('NEW', 's')})`, 'clearance needs its set-aside marker'),
);

export const setAsideClearancesSql =
  clearanceTable +
  markerDelete +
  clearanceInsert +
  row('attempt_set_aside_clearance_insert', 'BEFORE INSERT', CLEARANCES, 'attempt_set_aside_clearance_insert') +
  refuse('attempt_set_aside_clearance_update', 'BEFORE UPDATE', CLEARANCES, 'immutable set-aside clearance') +
  refuse('attempt_set_aside_clearance_retained', 'BEFORE DELETE', CLEARANCES, 'retained set-aside clearance') +
  frameFences(CLEARANCES) +
  row('attempt_set_aside_retained', 'BEFORE DELETE', TABLE, 'attempt_set_aside_retained');

export const setAsidesSql =
  tables +
  refuse('attempt_set_aside_update', 'BEFORE UPDATE', TABLE, 'immutable set-aside attempt') +
  frameFences(TABLE) +
  setAsideClearancesSql;
