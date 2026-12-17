import { globMatch } from '../dialect.js';
import { refuse, row } from './common.js';
import { originalFences } from './originals.js';
import { abortIf, triggerFunction } from './phases.js';

/**
 * Domain (c), output copy releases (decision 057, SQLite migration 051): one row per attempt
 * recording that the agent was asked to delete its finalised output copy, `pending` until its
 * cleanup receipt, then `cleaned`. Only the settlement purge of that attempt deletes it, and it
 * carries no retention fences. The FK to attempts is in `crossDomainSql` (`after-b.ts`).
 *
 * output_copy_release_insert reads both finalization tables, so it is a function; the update
 * check has no subquery and is the trigger's own WHEN.
 */
const TABLE = 'output_copy_releases';

const tables = `
CREATE TABLE ${TABLE} (
 attempt_id text PRIMARY KEY, run_id text NOT NULL UNIQUE, organization_id text NOT NULL, workspace_id text NOT NULL,
 release_id text NOT NULL UNIQUE CHECK(length(release_id)=36 AND ${globMatch('release_id', '*[^0-9a-f-]*', true)}),
 state text NOT NULL CHECK(state IN ('pending','cleaned')));
`;

const finalised = (table: string) =>
  `EXISTS(SELECT 1 FROM ${table} f WHERE f.attempt_id=NEW.attempt_id AND f.run_id=NEW.run_id
  AND f.organization_id=NEW.organization_id AND f.workspace_id=NEW.workspace_id)`;

const functions = triggerFunction(
  'output_copy_release_insert',
  abortIf(
    `NEW.state<>'pending' OR NOT (${finalised('execution_output_finalizations')}
  OR ${finalised('execution_output_absence_finalizations')})`,
    'copy release needs a finalised original',
  ),
);

const changed = ['attempt_id', 'run_id', 'organization_id', 'workspace_id', 'release_id']
  .map((column) => `NEW.${column} IS DISTINCT FROM OLD.${column}`)
  .join(' OR ');

const triggers =
  row('output_copy_release_insert', 'BEFORE INSERT', TABLE, 'output_copy_release_insert') +
  refuse(
    'output_copy_release_update',
    'BEFORE UPDATE',
    TABLE,
    'immutable copy release',
    `${changed} OR OLD.state<>'pending' OR NEW.state<>'cleaned'`,
  ) +
  originalFences(TABLE, {
    retention: false,
    settlementDelete: false,
    retained: { name: 'output_copy_release_retained', message: 'retained copy release' },
  });

export const copyReleasesSql = tables + functions + triggers;
