import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize, METADATA_SCHEMA_VERSION, transaction } from '../../src/adapters/outbound/sqlite/schema.js';
import { migration038 } from '../../src/adapters/outbound/sqlite/migration038.js';
import { seedFoundation, enqueue } from '../storage/execution-foundation-fixtures.js';
import { shipped } from '../storage/legacy027.js';
import { rows } from '../storage/clock-reason/fixtures.js';

function graph(db: Parameters<typeof rows>[0]) {
  return db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name').all();
}

it('classifies every real runs column, exempting only the two derived history fields', () => {
  const db = initialize(':memory:');
  try {
    const sql = String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='retention_run_update'").get()?.sql);
    const clause = /AFTER UPDATE OF ([\s\S]*?) ON runs/.exec(sql)?.[1];
    expect(clause).toBeDefined();
    const guarded = clause!.split(',').map((name) => name.trim());
    const columns = db
      .prepare('PRAGMA table_info(runs)')
      .all()
      .map((row) => String(row.name));
    expect([...guarded, 'history_summary_json', 'history_summary_due_ms'].sort()).toEqual(columns.sort());
    expect(new Set(guarded).size).toBe(guarded.length);
  } finally {
    db.close();
  }
});

it('upgrades populated shipped schema 37 with no row, receipt or accounting drift', () => {
  const root = mkdtempSync(join(tmpdir(), 'beetle-retention-038-'));
  const path = join(root, 'metadata.sqlite');
  const prior = shipped(37);
  try {
    const store = seedFoundation(prior, 4_000_000);
    enqueue(prior, store);
    expect(prior.prepare('PRAGMA user_version').get()?.user_version).toBe(37);
    const before = rows(prior);
    const schema = graph(prior);
    expect(before.find((table) => table.name === 'receipts')?.rows.length).toBeGreaterThan(0);
    expect(prior.prepare('SELECT charged_bytes FROM installation_storage_usage').get()?.charged_bytes).toBeGreaterThan(
      0,
    );
    prior.prepare('VACUUM INTO ?').run(path);
    prior.close();
    const upgraded = initialize(path);
    try {
      expect(upgraded.prepare('PRAGMA user_version').get()?.user_version).toBe(METADATA_SCHEMA_VERSION);
      expect(
        rows(upgraded).filter(
          (entry) =>
            !['execution_stopped_history', 'execution_source_stopped_history', 'attempt_targets', 'event_closures', 'output_copy_releases', 'oidc_owner', 'automation_token', 'attempt_set_asides'].includes(
              entry.name,
            ),
        ),
      ).toEqual(before);
      const beforeByName = new Map(schema.map((row) => [row.name, row.sql]));
      const addedLater = [
        'exports_cancelled_by',
        'exports_revision_ready',
        'attempt_targets',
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
        'output_copy_releases',
        'output_copy_release_insert',
        'output_copy_release_update',
        'output_copy_release_retained',
        'settlement_output_copy_releases_insert',
        'settlement_output_copy_releases_update',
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
        'attempt_set_aside_run',
        'attempt_set_aside_update',
        'attempt_set_aside_retained',
        'retention_funding_attempt_set_asides_insert',
        'retention_funding_attempt_set_asides_update',
        'retention_funding_attempt_set_asides_delete',
        'settlement_attempt_set_asides_insert',
        'settlement_attempt_set_asides_update',
        'settlement_attempt_set_asides_delete',
      ];
      const current = graph(upgraded).filter(
        (row) => !String(row.name).includes('stopped_history') && !addedLater.includes(String(row.name)),
      );
      expect(current.map((row) => row.name)).toEqual(schema.map((row) => row.name));
      expect(current.filter((row) => beforeByName.get(row.name) !== row.sql).map((row) => row.name)).toEqual([
        'export_jobs',
        'export_input_retained',
        'inputs_identity',
        'output_header_update',
        'retention_run_update',
        'run_notes_retained',
        'output_absence_evidence',
        'output_finalization_evidence',
      ]);
      expect(upgraded.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(upgraded.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally {
      upgraded.close();
    }
  } finally {
    if (prior.isOpen) prior.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('rolls a late migration failure back with the original trigger, version and every retained row', () => {
  const db = shipped(37);
  try {
    const store = seedFoundation(db, 4_000_000);
    enqueue(db, store);
    const before = rows(db);
    const schema = graph(db);
    expect(() => transaction(db, () => db.exec(migration038 + '\nSELECT * FROM missing_migration_038;'))).toThrow();
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(37);
    expect(rows(db)).toEqual(before);
    expect(graph(db)).toEqual(schema);
  } finally {
    db.close();
  }
});
