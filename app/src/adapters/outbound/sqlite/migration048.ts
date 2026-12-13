import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/**
 * The automatic-profile browser session (migration 014) stored its cookie in plain text.
 * From schema 48 only the cookie's SHA-256 digest (base64url) persists, as `cookieSha256`.
 * A stored legacy session is hashed in place as the next version, so a browser holding the
 * cookie stays signed in across the upgrade; secure_delete zeroes the bytes it frees. A row
 * that is not exactly a legacy session is left as it is: the reader keeps refusing it as
 * `unavailable`, as before. Frozen: never derive this from the current session shape.
 */
const SECRET = /^[A-Za-z0-9_-]{43}$/;
const LEGACY_KEYS = ['cookie', 'csrfToken', 'expiresAt', 'issuedAt'];

function hashedLegacy(json: string): string | undefined {
  const legacy = JSON.parse(json) as Record<string, unknown>;
  if (legacy === null || typeof legacy !== 'object' || Array.isArray(legacy)) return undefined;
  if (Object.keys(legacy).sort().join() !== LEGACY_KEYS.join()) return undefined;
  const { cookie, csrfToken, expiresAt, issuedAt } = legacy;
  if (typeof cookie !== 'string' || !SECRET.test(cookie)) return undefined;
  const cookieSha256 = createHash('sha256').update(cookie, 'ascii').digest('base64url');
  // Canonical (sorted) key order, as the session writer stores it.
  return JSON.stringify({ cookieSha256, csrfToken, expiresAt, issuedAt });
}

export function migrate048(db: DatabaseSync): void {
  const row = db
    .prepare(
      `SELECT session_json FROM local_browser_session WHERE id=1 AND typeof(session_json)='text'
       AND length(CAST(session_json AS BLOB))<=1024 AND json_valid(session_json)`,
    )
    .get();
  const hashed = typeof row?.session_json === 'string' ? hashedLegacy(row.session_json) : undefined;
  if (hashed !== undefined) {
    const secureDelete = db.prepare('PRAGMA secure_delete').get()?.secure_delete;
    db.exec('PRAGMA secure_delete=ON');
    try {
      db.prepare('UPDATE local_browser_session SET version=version+1,session_json=? WHERE id=1').run(hashed);
    } finally {
      db.exec(`PRAGMA secure_delete=${secureDelete === 1 ? 'ON' : 'OFF'}`);
    }
  }
  db.exec('PRAGMA user_version=48;');
}
