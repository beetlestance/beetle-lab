import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize, METADATA_SCHEMA_VERSION, transaction } from '../../src/adapters/outbound/sqlite/schema.js';
import { LocalSessions } from '../../src/adapters/outbound/sqlite/local-session/index.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function database() {
  const root = await mkdtemp(join(tmpdir(), 'beetle-automation-token-'));
  roots.push(root);
  return initialize(join(root, 'metadata.sqlite'));
}
const insert = (digest: string) =>
  `INSERT INTO automation_token(id,version,token_sha256,created_at) VALUES(1,?,'${digest}','2026-12-17T08:00:00.000Z')`;

it('creates the token row from schema 53: version 1 first, then +1, cleared but never deleted', async () => {
  const db = await database();
  try {
    expect(METADATA_SCHEMA_VERSION).toBeGreaterThanOrEqual(53);
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(METADATA_SCHEMA_VERSION);
    expect(() => db.prepare(insert('A'.repeat(43))).run(2)).toThrow('automation token starts at version 1');
    expect(() => db.prepare(insert('short')).run(1)).toThrow();
    db.prepare(insert('A'.repeat(43))).run(1);
    expect(() => db.exec('UPDATE automation_token SET version=3')).toThrow('monotonic automation token');
    expect(() => db.exec('UPDATE automation_token SET id=2,version=2')).toThrow('monotonic automation token');
    expect(() => db.exec('DELETE FROM automation_token')).toThrow('retained automation token');
    expect(() => db.exec('UPDATE automation_token SET version=2,created_at=NULL')).toThrow();
    db.exec('UPDATE automation_token SET version=2,token_sha256=NULL,created_at=NULL');
    expect(db.prepare('SELECT version,token_sha256 FROM automation_token').get()).toEqual({
      version: 2,
      token_sha256: null,
    });
  } finally {
    db.close();
  }
});

it('reads a row that is not a valid token as unavailable, never as absent', async () => {
  const db = await database();
  try {
    transaction(db, () => db.prepare(insert('+'.repeat(43))).run(1));
    expect(() => new LocalSessions(db).execute({ kind: 'loadAutomationToken' })).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
  } finally {
    db.close();
  }
});
