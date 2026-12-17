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
  const root = await mkdtemp(join(tmpdir(), 'beetle-oidc-owner-'));
  roots.push(root);
  return initialize(join(root, 'metadata.sqlite'));
}
const insert =
  "INSERT INTO oidc_owner(id,version,issuer,subject,owner_email,email,name,claimed_at) VALUES(1,?,'https://i.example.test','sub','o@example.test',NULL,NULL,'2026-12-17T08:00:00.000Z')";

it('creates the owner row at schema 52: version 1 first, then +1, never deleted, bounded columns', async () => {
  const db = await database();
  try {
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(METADATA_SCHEMA_VERSION);
    expect(() => db.prepare(insert).run(2)).toThrow('oidc owner starts at version 1');
    db.prepare(insert).run(1);
    expect(() => db.exec('UPDATE oidc_owner SET version=3')).toThrow('monotonic oidc owner');
    expect(() => db.exec('UPDATE oidc_owner SET id=2,version=2')).toThrow('monotonic oidc owner');
    expect(() => db.exec('DELETE FROM oidc_owner')).toThrow('retained oidc owner');
    expect(() => db.exec(`UPDATE oidc_owner SET version=2,subject='${'s'.repeat(256)}'`)).toThrow();
    expect(() => db.exec("UPDATE oidc_owner SET version=2,claimed_at='today'")).toThrow();
    db.exec("UPDATE oidc_owner SET version=2,name='Owner'");
    expect(db.prepare('SELECT version,name FROM oidc_owner').get()).toEqual({ version: 2, name: 'Owner' });
  } finally {
    db.close();
  }
});

it('reads a row that is not a valid owner as unavailable, never as unowned', async () => {
  const db = await database();
  try {
    transaction(db, () => db.prepare(insert.replace("'sub'", "'sub\u0001'")).run(1));
    expect(() => new LocalSessions(db).execute({ kind: 'loadOidcOwner' })).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
  } finally {
    db.close();
  }
});
