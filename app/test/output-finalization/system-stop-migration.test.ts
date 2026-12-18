import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { initialize, METADATA_SCHEMA_VERSION, transaction } from '../../src/adapters/outbound/sqlite/schema.js';
import { migration039 } from '../../src/adapters/outbound/sqlite/migration039.js';
import { enqueue, seedFoundation } from '../storage/execution-foundation-fixtures.js';
import { shipped } from '../storage/legacy027.js';
import { rows } from '../storage/clock-reason/fixtures.js';

it('upgrades populated schema 38 with only the output evidence DDL changes and no data drift', () => {
  const root = mkdtempSync(join(tmpdir(), 'beetle-stop-039-'));
  const path = join(root, 'metadata.sqlite');
  const old = shipped(38);
  const schema = (db: typeof old) => db.prepare('SELECT name,sql FROM sqlite_schema ORDER BY name').all();
  try {
    enqueue(old, seedFoundation(old, 4_000_000));
    const before = rows(old);
    const prior = schema(old);
    expect(() => transaction(old, () => old.exec(migration039 + 'SELECT * FROM missing_after_039;'))).toThrow();
    expect(old.prepare('PRAGMA user_version').get()?.user_version).toBe(38);
    expect(schema(old)).toEqual(prior);
    expect(rows(old)).toEqual(before);
    old.prepare('VACUUM INTO ?').run(path);
    const next = initialize(path);
    try {
      expect(next.prepare('PRAGMA user_version').get()?.user_version).toBe(METADATA_SCHEMA_VERSION);
      expect(
        rows(next).filter(
          (entry) =>
            !['execution_stopped_history', 'execution_source_stopped_history', 'attempt_targets', 'event_closures', 'output_copy_releases', 'oidc_owner', 'automation_token', 'attempt_set_asides'].includes(
              entry.name,
            ),
        ),
      ).toEqual(before);
      const changed = new Set([
        'output_finalization_evidence',
        'output_header_update',
        'output_absence_evidence',
        'execution_stopped_history',
        'stopped_history_insert',
        'stopped_history_update',
        'stopped_history_delete',
        'sqlite_autoindex_execution_stopped_history_1',
        'execution_source_stopped_history',
        'source_stopped_history_insert',
        'source_stopped_history_update',
        'source_stopped_history_delete',
        'sqlite_autoindex_execution_source_stopped_history_1',
        'export_jobs',
        'exports_cancelled_by',
        'exports_revision_ready',
        'inputs_identity',
        'attempt_targets',
        'run_notes_retained',
        'settlement_run_notes_insert',
        'settlement_run_notes_update',
        'settlement_history_note_grams_delete',
        'settlement_history_note_grams_insert',
        'settlement_history_note_grams_update',
        'event_closures',
        'event_closure_insert',
        'event_closure_update',
        'event_closure_retained',
        'settlement_event_closures_insert',
        'settlement_event_closures_update',
        'sqlite_autoindex_event_closures_1',
        'export_input_retained',
        'output_copy_releases',
        'output_copy_release_insert',
        'output_copy_release_update',
        'output_copy_release_retained',
        'settlement_output_copy_releases_insert',
        'settlement_output_copy_releases_update',
        'sqlite_autoindex_output_copy_releases_1',
        'sqlite_autoindex_output_copy_releases_2',
        'sqlite_autoindex_output_copy_releases_3',
        'oidc_owner',
        'oidc_owner_insert',
        'oidc_owner_update',
        'oidc_owner_retained',
        'retention_funding_oidc_owner_insert',
        'retention_funding_oidc_owner_update',
        'retention_funding_oidc_owner_delete',
        'settlement_oidc_owner_insert',
        'settlement_oidc_owner_update',
        'settlement_oidc_owner_delete',
        'automation_token',
        'automation_token_insert',
        'automation_token_update',
        'automation_token_retained',
        'retention_funding_automation_token_insert',
        'retention_funding_automation_token_update',
        'retention_funding_automation_token_delete',
        'settlement_automation_token_insert',
        'settlement_automation_token_update',
        'settlement_automation_token_delete',
        'attempt_set_asides',
        'sqlite_autoindex_attempt_set_asides_1',
        'attempt_set_aside_run',
        'attempt_set_aside_update',
        'attempt_set_aside_retained',
        'retention_funding_attempt_set_asides_insert',
        'retention_funding_attempt_set_asides_update',
        'retention_funding_attempt_set_asides_delete',
        'settlement_attempt_set_asides_insert',
        'settlement_attempt_set_asides_update',
        'settlement_attempt_set_asides_delete',
      ]);
      expect(schema(next).filter((row) => !changed.has(String(row.name)))).toEqual(
        prior.filter((row) => !changed.has(String(row.name))),
      );
      expect(next.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally {
      next.close();
    }
  } finally {
    old.close();
    rmSync(root, { recursive: true, force: true });
  }
});
