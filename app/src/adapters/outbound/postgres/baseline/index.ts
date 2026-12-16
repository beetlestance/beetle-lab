import { afterBForeignKeys, afterBSql, afterBTriggerNames } from './after-b.js';
import { closuresSql } from './closures.js';
import { commonSql } from './common.js';
import { deletionsSql } from './deletions.js';
import { evidenceViewsSql } from './evidence-views.js';
import { historySql } from './history.js';
import { installationSql } from './installation.js';
import { inputsSql } from './inputs.js';
import { namespacesSql } from './namespaces.js';
import { outputsSql } from './outputs.js';
import { retentionSql } from './retention.js';
import { settlementSql } from './settlement.js';
import { suitesSql } from './suites.js';

/**
 * The PostgreSQL baseline: one script that creates metadata schema 50 directly, in place of the
 * SQLite migration chain. It is the same number as `METADATA_SCHEMA_VERSION` in `sqlite/schema.ts`;
 * `app/test/storage/dialect-equivalence.test.ts` holds the two together.
 *
 * Split by domain so each step appends files: (a) namespaces, installation rows, suites and
 * inputs (P4a); (b) runs, dispatch, execution and events (P4b); (c) outputs, settlement,
 * retention, history and search (P4c). Each domain runs after the ones before it.
 */
export const POSTGRES_BASELINE_SCHEMA_VERSION = 50;

export interface BaselineDomain {
  readonly name: string;
  readonly tables: readonly string[];
  readonly sql: string;
}

export const baselineDomains: readonly BaselineDomain[] = [
  {
    name: 'a',
    tables: [
      'organizations',
      'workspaces',
      'folders',
      'namespace_deletions',
      'settings',
      'receipts',
      'local_browser_session',
      'installation_storage_usage',
      'suites',
      'suite_revisions',
      'suite_revision_run_counts',
      'input_blobs',
      'input_shapes',
      'input_usage_counts',
      'revision_input_pins',
    ],
    sql: namespacesSql + installationSql + suitesSql + inputsSql,
  },
  {
    name: 'c',
    tables: [
      'execution_output_payloads',
      'execution_output_slots',
      'execution_output_sources',
      'execution_output_finalizations',
      'execution_output_absences',
      'execution_output_absence_finalizations',
      'output_deletion_intents',
      'output_deletion_files',
      'backend_cleanup_controls',
      'backend_output_cleanup_acks',
      'backend_replay_storage',
      'backend_retired_runs',
      'history_name_grams',
      'history_name_progress',
      'history_note_grams',
      'execution_stopped_history',
      'execution_source_stopped_history',
      'retention_storage',
      'retention_workspace_epochs',
      'retention_snapshots',
      'retention_progress',
    ],
    sql: outputsSql + closuresSql + deletionsSql + settlementSql + historySql + retentionSql,
  },
];

/**
 * The domain (c) objects that need P4b's domain (b) tables (`after-b.ts`, `evidence-views.ts`):
 * the (c) FKs to (b) parents, runs' history_summary_capture and the two closure evidence views.
 * `baselineSql` does not apply them: once P4b is merged, the coordinator appends `sql` after the
 * (c) domain, beside P4b's `domainBAfterCSql`, and drops the `foreignKeys` exclusion from the
 * domain (c) shape test (`postgres-baseline/domains.ts`).
 */
export const domainCAfterB = {
  sql: afterBSql + evidenceViewsSql,
  foreignKeys: afterBForeignKeys.map(({ table, columns }) => ({ table, columns })),
  triggers: afterBTriggerNames,
  views: ['output_absence_evidence', 'output_finalization_evidence'],
} as const;

const APPLICATION_GRAMS =
  'history_search_terms() fold; the application writes the grams (postgres/history-grams.ts, P5)';

/**
 * SQLite triggers on built tables that the baseline does not create, and why. The four folds call
 * the `history_search_terms` callback: Postgres gets the same grams from the application
 * (`postgres/history-grams.ts`, wired in P5), as it does for run_notes_history_insert/update on
 * P4b's run_notes. export_input_retained reads export_input_pins, which P4b's domain (b) builds.
 */
export const deferredTriggers: Readonly<Record<string, string>> = {
  export_input_retained: 'reads export_input_pins; created by P4b (baseline/export-custody.ts)',
  folders_history_insert: APPLICATION_GRAMS,
  folders_history_rename: APPLICATION_GRAMS,
  suites_history_insert: APPLICATION_GRAMS,
  suites_history_rename: APPLICATION_GRAMS,
};

/** The whole baseline for the domains built so far, ending with the schema-number row. */
export function baselineSql(): string {
  const domains = baselineDomains.map((domain) => `-- domain (${domain.name})\n${domain.sql}`).join('\n');
  return `${commonSql}\n${domains}\nINSERT INTO beetle_meta(id,schema_version) VALUES(1,${POSTGRES_BASELINE_SCHEMA_VERSION});\n`;
}
