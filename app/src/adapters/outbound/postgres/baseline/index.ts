import { afterBSql } from './after-b.js';
import { domainBAfterCSql } from './after-c.js';
import { closuresSql } from './closures.js';
import { commonSql } from './common.js';
import { copyReleasesSql } from './copy-releases.js';
import { deletionsSql } from './deletions.js';
import { dispatchSql } from './dispatch.js';
import { eventsSql } from './events.js';
import { evidenceViewsSql } from './evidence-views.js';
import { executionSql } from './execution.js';
import { exportCustodySql } from './export-custody.js';
import { exportsSql } from './exports.js';
import { historySql } from './history.js';
import { installationSql } from './installation.js';
import { inputsSql } from './inputs.js';
import { namespacesSql } from './namespaces.js';
import { oidcOwnerSql } from './oidc-owner.js';
import { automationTokenSql } from './automation-token.js';
import { accessSql } from './access.js';
import { agentsSql } from './agents.js';
import { outputsSql } from './outputs.js';
import { chartJobsSql } from './chart-jobs.js';
import { liveHistorySql } from './live-history.js';
import { retentionSql } from './retention.js';
import { runsSql } from './runs.js';
import { settlementSql } from './settlement.js';
import { setAsidesSql } from './set-asides.js';
import { suitesSql } from './suites.js';
import { environmentExportStepSql, environmentRunStepSql, environmentStepSql } from '../steps/step072.js';
import { environmentSecretStepSql } from '../steps/step073.js';
import { accountEnvironmentStepSql } from '../steps/step074.js';
import { suiteDeletionStepSql } from '../steps/step075.js';
import { organizationRoleStepSql } from '../steps/step076.js';

/**
 * The PostgreSQL baseline: one script that creates metadata schema 76 directly, in place of the
 * SQLite migration chain. It is the same number as `METADATA_SCHEMA_VERSION` in `sqlite/schema.ts`;
 * `app/test/storage/dialect-equivalence.test.ts` holds the two together.
 *
 * Split by domain: (a) namespaces, installation rows, suites and inputs (P4a); (b) runs, dispatch,
 * execution, events and standalone exports (P4b); (c) outputs, settlement, retention, history and
 * search (P4c). Each domain runs after the ones before it; then the cross-domain objects: the (b)
 * triggers that read (c) tables (`after-c.ts`), the (c) FKs to (b) parents with runs'
 * history_summary_capture (`after-b.ts`), and the closure evidence views (`evidence-views.ts`).
 */
export const POSTGRES_BASELINE_SCHEMA_VERSION = 76;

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
      'oidc_owner',
      'automation_token',
      'access_users',
      'access_service_accounts',
      'access_service_account_environments',
      'access_grants',
      'access_organization_grants',
      'access_sessions',
      'access_tokens',
      'oauth_clients',
      'access_seen_machines',
      'access_audit',
      'access_settings',
      'access_attribution',
      'agents',
      'agent_requirements',
      'personal_agents_off',
      'suites',
      'suite_revisions',
      'suite_revision_run_counts',
      'input_blobs',
      'input_shapes',
      'input_usage_counts',
      'revision_input_pins',
      'environments',
      'environment_versions',
      'environment_workspace_values',
      'environment_person_values',
      'environment_secrets',
      'suite_deletions',
    ],
    sql:
      namespacesSql +
      installationSql +
      oidcOwnerSql +
      automationTokenSql +
      accessSql +
      accountEnvironmentStepSql +
      organizationRoleStepSql +
      agentsSql +
      suitesSql +
      environmentStepSql +
      environmentSecretStepSql +
      inputsSql +
      suiteDeletionStepSql,
  },
  {
    name: 'b',
    tables: [
      'runs',
      'run_pins',
      'run_notes',
      'attempts',
      'attempt_targets',
      'execution_orders',
      'execution_intents',
      'dispatch_outbox',
      'execution_records',
      'attempt_output_allocations',
      'event_cursors',
      'run_events',
      'event_closures',
      'export_jobs',
      'export_originals',
      'export_input_pins',
      'export_sources',
      'export_artifacts',
      'export_absences',
    ],
    sql:
      runsSql +
      environmentRunStepSql +
      dispatchSql +
      executionSql +
      eventsSql +
      exportsSql +
      environmentExportStepSql +
      exportCustodySql,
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
      'output_copy_releases',
      'attempt_set_asides',
      'attempt_set_aside_clearances',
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
      'execution_stopped_chart_jobs',
      'execution_live_history',
      'execution_live_windows',
      'retention_storage',
      'retention_workspace_epochs',
      'retention_snapshots',
      'retention_progress',
    ],
    sql:
      outputsSql +
      closuresSql +
      copyReleasesSql +
      setAsidesSql +
      deletionsSql +
      settlementSql +
      historySql +
      chartJobsSql +
      liveHistorySql +
      retentionSql,
  },
];

/** The objects that join domains (b) and (c), created after both. */
export const crossDomainSql = domainBAfterCSql + afterBSql + evidenceViewsSql;

const APPLICATION_GRAMS =
  'history_search_terms() fold; the application writes the grams (postgres/history-grams.ts, P5)';

/**
 * SQLite triggers on built tables that the baseline does not create, and why: each calls the
 * `history_search_terms` callback, and Postgres gets the same grams from the application
 * (`postgres/history-grams.ts`, wired in P5).
 */
export const deferredTriggers: Readonly<Record<string, string>> = {
  folders_history_insert: APPLICATION_GRAMS,
  folders_history_rename: APPLICATION_GRAMS,
  suites_history_insert: APPLICATION_GRAMS,
  suites_history_rename: APPLICATION_GRAMS,
  run_notes_history_insert: APPLICATION_GRAMS,
  run_notes_history_update: APPLICATION_GRAMS,
};

/** The whole baseline, ending with the schema-number row. */
/**
 * Plan P7: SQLite's `PRAGMA defer_foreign_keys=ON` (backend settlement's purge, whose attempts
 * and execution intents reference each other) defers every foreign key to COMMIT. Postgres's
 * `SET CONSTRAINTS ALL DEFERRED` defers only deferrable ones, so every foreign key that is not
 * already deferred becomes `DEFERRABLE INITIALLY IMMEDIATE`: checked per statement as before,
 * deferred only where that pragma asks.
 */
export const deferrableForeignKeysSql = `DO $$ DECLARE c record; BEGIN
 FOR c IN SELECT conrelid::regclass AS t, conname FROM pg_constraint
  WHERE contype='f' AND NOT condeferrable AND connamespace=current_schema()::regnamespace ORDER BY conrelid, conname
 LOOP EXECUTE format('ALTER TABLE %s ALTER CONSTRAINT %I DEFERRABLE INITIALLY IMMEDIATE', c.t, c.conname); END LOOP;
END $$;
`;

export function baselineSql(): string {
  const domains = baselineDomains.map((domain) => `-- domain (${domain.name})\n${domain.sql}`).join('\n');
  return `${commonSql}\n${domains}\n-- cross-domain\n${crossDomainSql}\n${deferrableForeignKeysSql}INSERT INTO beetle_meta(id,schema_version) VALUES(1,${POSTGRES_BASELINE_SCHEMA_VERSION});\n`;
}
