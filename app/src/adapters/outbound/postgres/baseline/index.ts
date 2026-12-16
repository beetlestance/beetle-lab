import { commonSql } from './common.js';
import { installationSql } from './installation.js';
import { inputsSql } from './inputs.js';
import { namespacesSql } from './namespaces.js';
import { suitesSql } from './suites.js';

/**
 * The PostgreSQL baseline: one script that creates metadata schema 50 directly, in place of the
 * SQLite migration chain. It is the same number as `METADATA_SCHEMA_VERSION` in `sqlite/schema.ts`;
 * `app/test/storage/dialect-equivalence.test.ts` holds the two together.
 *
 * Split by domain so each step appends files: (a) namespaces, installation rows, suites and
 * inputs (P4a, here); (b) runs, dispatch, execution and events (P4b); (c) outputs, settlement,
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
];

/**
 * SQLite triggers on domain (a) tables that the domain (a) files do not create, and why. Each
 * reads a table of a later domain, or calls a `db.function` callback that P3 retired.
 */
export const deferredTriggers: Readonly<Record<string, string>> = {
  export_input_retained: 'reads export_input_pins; added with the export tables',
  retention_batch_request: 'reads retention_snapshots; P4c',
  folders_history_delete: 'writes history_name_grams; P4c',
  suites_history_delete: 'writes history_name_grams; P4c',
  folders_history_insert: 'history_search_terms() fold; P4c writes the grams from the application',
  folders_history_rename: 'history_search_terms() fold; P4c writes the grams from the application',
  suites_history_insert: 'history_search_terms() fold; P4c writes the grams from the application',
  suites_history_rename: 'history_search_terms() fold; P4c writes the grams from the application',
};

/** The whole baseline for the domains built so far, ending with the schema-number row. */
export function baselineSql(): string {
  const domains = baselineDomains.map((domain) => `-- domain (${domain.name})\n${domain.sql}`).join('\n');
  return `${commonSql}\n${domains}\nINSERT INTO beetle_meta(id,schema_version) VALUES(1,${POSTGRES_BASELINE_SCHEMA_VERSION});\n`;
}
