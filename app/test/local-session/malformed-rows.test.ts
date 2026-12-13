import { expect, it } from 'vitest';
import { claimsFixture } from '../storage/dispatch-claim-fixtures.js';
import { corruptRow } from '../storage/corrupt-row-fixture.js';

const session = {
  cookieSha256: 'a'.repeat(43),
  csrfToken: 'b'.repeat(43),
  issuedAt: '2026-11-12T00:00:00.000Z',
  expiresAt: '2026-11-12T08:00:00.000Z',
};

it.each([
  ['unparseable JSON', 'UPDATE local_browser_session SET session_json=\'{"cookie":\''],
  ['an oversized cell', `UPDATE local_browser_session SET session_json='"${'x'.repeat(2000)}"'`],
  ['a blob', "UPDATE local_browser_session SET session_json=X'7B7D'"],
  ['a foreign shape', 'UPDATE local_browser_session SET session_json=\'{"cookie":"short"}\''],
  ['an unsafe version', 'UPDATE local_browser_session SET version=9007199254740992'],
  [
    'a plaintext cookie (the pre-48 shape)',
    `UPDATE local_browser_session SET session_json='${JSON.stringify({ ...session, cookieSha256: undefined, cookie: 'c'.repeat(43) })}'`,
  ],
])('refuses a stored local session holding %s on load', (_name, sql) => {
  const f = claimsFixture();
  try {
    f.store.execute({ kind: 'saveLocalSession', expectedVersion: 0, session });
    corruptRow(f.db, 'local_browser_session', sql);
    expect(() => f.store.execute({ kind: 'loadLocalSession' })).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
  } finally {
    f.db.close();
  }
});
