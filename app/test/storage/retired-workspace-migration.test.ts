import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { initialize, METADATA_SCHEMA_VERSION } from '../../src/adapters/outbound/sqlite/schema.js';
import { shipped } from './legacy027.js';
import { enqueue, seedFoundation } from './execution-foundation-fixtures.js';
import { uuid } from './fixture.js';

// Migration 050 (decision 056), tested from the floor (2.0.2, metadata schema 47).
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

/** Writes rows the floor's triggers would refuse here (a pin on a queued Run, a raw retirement). */
function raw(db: DatabaseSync, tables: readonly string[], edit: () => void): void {
  const triggers = tables.flatMap((table) =>
    db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name=?").all(table),
  );
  for (const trigger of triggers) db.exec(`DROP TRIGGER "${String(trigger.name)}"`);
  try {
    edit();
  } finally {
    for (const trigger of triggers) db.exec(String(trigger.sql));
  }
}

/** A floor store with one pinned Run whose workspace is retired, upgraded by the startup chain. */
function upgraded(): DatabaseSync {
  const root = mkdtempSync(join(tmpdir(), 'beetle-retired-050-'));
  roots.push(root);
  const path = join(root, 'metadata.sqlite');
  const prior = shipped(47);
  try {
    expect(prior.prepare('PRAGMA user_version').get()?.user_version).toBe(47);
    const store = seedFoundation(prior, 4_000_000);
    const { run } = enqueue(prior, store, 70);
    raw(prior, ['run_pins', 'workspaces'], () => {
      prior
        .prepare('INSERT INTO run_pins SELECT id,organization_id,workspace_id,?,? FROM runs WHERE id=?')
        .run('2026-11-12T00:00:00.000Z', uuid(7000), run.id);
      prior.prepare('UPDATE workspaces SET retired=1,folded_name=char(1)||id WHERE id=?').run(uuid(2));
    });
    expect(prior.prepare('SELECT count(*) n FROM run_pins').get()?.n).toBe(1);
    prior.prepare('VACUUM INTO ?').run(path);
  } finally {
    prior.close();
  }
  return initialize(path);
}

it('releases the pins of workspaces retired before schema 50, once, and keeps the pin guards', () => {
  const db = upgraded();
  try {
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(METADATA_SCHEMA_VERSION);
    expect(db.prepare('SELECT count(*) n FROM run_pins').get()?.n).toBe(0);
    expect(db.prepare('SELECT count(*) n FROM runs').get()?.n).toBe(1);
    const triggers = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND name IN ('run_pin_delete','inputs_identity','export_input_retained') ORDER BY name",
      )
      .all()
      .map((row) => row.name);
    expect(triggers).toEqual(['export_input_retained', 'inputs_identity', 'run_pin_delete']);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
  } finally {
    db.close();
  }
});
