import { afterEach, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { initialize, METADATA_SCHEMA_VERSION } from '../../src/adapters/outbound/sqlite/schema.js';
import { LocalSessions } from '../../src/adapters/outbound/sqlite/local-session/index.js';
import { SessionAuthority } from '../../src/adapters/inbound/http/session/state.js';
import { shipped } from '../storage/legacy027.js';

// Migration 048: the floor (2.0.2, metadata schema 47) stored the session cookie in plain text.
const cookie = 'PLAINTEXT_COOKIE_CANARY'.padEnd(43, 'c');
const legacy = {
  cookie,
  csrfToken: 'b'.repeat(43),
  expiresAt: '2026-11-12T08:00:00.000Z',
  issuedAt: '2026-11-12T00:00:00.000Z',
};
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

/** A shipped schema-47 store holding `sessionJson`, upgraded by the current startup chain. */
function upgraded(sessionJson: string | null): { path: string; db: DatabaseSync } {
  const root = mkdtempSync(join(tmpdir(), 'beetle-session-048-'));
  roots.push(root);
  const path = join(root, 'metadata.sqlite');
  const prior = shipped(47);
  try {
    expect(prior.prepare('PRAGMA user_version').get()?.user_version).toBe(47);
    prior.prepare('INSERT INTO local_browser_session(id,version,session_json) VALUES(1,3,?)').run(sessionJson);
    prior.prepare('VACUUM INTO ?').run(path);
  } finally {
    prior.close();
  }
  return { path, db: initialize(path) };
}
const row = (db: DatabaseSync) => db.prepare('SELECT version,session_json FROM local_browser_session').get();

it('hashes a stored plaintext cookie in place, leaves no copy in the file and keeps the browser signed in', () => {
  const { path, db } = upgraded(JSON.stringify(legacy));
  const cookieSha256 = createHash('sha256').update(cookie).digest('base64url');
  let stored;
  try {
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(METADATA_SCHEMA_VERSION);
    const session = {
      cookieSha256,
      csrfToken: legacy.csrfToken,
      expiresAt: legacy.expiresAt,
      issuedAt: legacy.issuedAt,
    };
    expect(row(db)).toEqual({ version: 4, session_json: JSON.stringify(session) });
    stored = new LocalSessions(db).execute({ kind: 'loadLocalSession' });
    expect(stored).toEqual({ version: 4, session });
  } finally {
    db.close();
  }
  for (const file of [path, `${path}-wal`])
    if (existsSync(file)) expect(readFileSync(file).includes(Buffer.from('PLAINTEXT_COOKIE_CANARY'))).toBe(false);
  const authority = new SessionAuthority({
    monotonicNow: () => 0,
    wallNow: () => Date.parse('2026-11-12T01:00:00.000Z'),
  });
  authority.restore(stored.session);
  expect(authority.authenticate(cookie)).toMatchObject({ csrfToken: legacy.csrfToken, expiresAt: legacy.expiresAt });
  expect(() => authority.authenticate('d'.repeat(43))).toThrow();
});

it.each([
  ['a signed-out record', null],
  ['a foreign session shape', JSON.stringify({ ...legacy, extra: true })],
  ['a malformed cookie', JSON.stringify({ ...legacy, cookie: 'short' })],
])('leaves %s exactly as it was', (_name, sessionJson) => {
  const { db } = upgraded(sessionJson);
  try {
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(METADATA_SCHEMA_VERSION);
    expect(row(db)).toEqual({ version: 3, session_json: sessionJson });
    if (sessionJson !== null)
      expect(() => new LocalSessions(db).execute({ kind: 'loadLocalSession' })).toThrow(
        expect.objectContaining({ code: 'unavailable' }),
      );
  } finally {
    db.close();
  }
});
