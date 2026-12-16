import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { initialize } from '../../../src/adapters/outbound/sqlite/schema.js';
import { guardState } from '../../../src/adapters/outbound/sqlite/guard-state/index.js';
import type { GuardName } from '../../../src/adapters/outbound/sqlite/guard-state/index.js';

export { uuid } from '../../domain/fixtures.js';
export const hex = (c: string): string => c.repeat(64);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** A fully migrated synthetic metadata file with the production guard callbacks registered. */
export function metadata(): DatabaseSync {
  const root = mkdtempSync(join(tmpdir(), 'beetle-guard-checks-'));
  roots.push(root);
  return initialize(join(root, 'metadata.sqlite'));
}
/**
 * The write a PostgreSQL trigger would see with the application check skipped: the guard flag is
 * raised as an executor raises it, but no permit was prepared and no pre-write check ran.
 */
export function rawWriteInFrame(
  db: DatabaseSync,
  frame: readonly [GuardName, string],
  sql: string,
  ...params: SQLInputValue[]
): void {
  const guards = guardState(db);
  db.exec('BEGIN IMMEDIATE');
  guards.raise(...frame);
  try {
    db.prepare(sql).run(...params);
  } finally {
    guards.clear(frame[0]);
    db.exec('ROLLBACK');
  }
}
