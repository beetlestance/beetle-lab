import { describe, expect, it } from 'vitest';
import type { OidcOwner } from '../../src/ports/oidc-owner.js';
import { DIALECTS, dialectFixture, requirePostgresInCi } from './dialects.js';

const owner: OidcOwner = {
  issuer: 'https://identity.example.test/realms/lab',
  subject: 'owner-subject',
  ownerEmail: 'owner@example.test',
  email: 'owner@example.test',
  name: 'Synthetic Ówner',
  claimedAt: '2026-12-17T08:00:00.000Z',
};

requirePostgresInCi();
describe.each(DIALECTS)('the OIDC owner (decision 058) conforms on %s', (dialect) => {
  const fixture = dialectFixture(dialect);

  it('starts unowned, claims once by compare-and-swap and keeps the row across a restart', async () => {
    const path = fixture.path();
    let metadata = await fixture.open(path);
    await expect(metadata.oidcOwners.load()).resolves.toEqual({ version: 0, owner: null });
    await expect(metadata.oidcOwners.save(0, owner)).resolves.toEqual({ version: 1, owner });
    // A replayed save whose write committed answers its own result; another stale one conflicts.
    await expect(metadata.oidcOwners.save(0, owner)).resolves.toEqual({ version: 1, owner });
    await expect(metadata.oidcOwners.save(0, { ...owner, subject: 'other' })).rejects.toMatchObject({ code: 'conflict' });
    const renamed = { ...owner, name: null, email: null };
    await expect(metadata.oidcOwners.save(1, renamed)).resolves.toEqual({ version: 2, owner: renamed });
    await fixture.close(metadata);
    metadata = await fixture.open(path);
    await expect(metadata.oidcOwners.load()).resolves.toEqual({ version: 2, owner: renamed });
  });

  it('refuses a malformed owner before storage', async () => {
    const metadata = await fixture.open();
    for (const value of [
      { ...owner, subject: 'x'.repeat(256) },
      { ...owner, issuer: 'https://identity.example.test/é' },
      { ...owner, ownerEmail: 'not-an-email' },
      { ...owner, claimedAt: 'yesterday' },
      { ...owner, extra: 1 },
    ])
      await expect(metadata.oidcOwners.save(0, value as OidcOwner)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(metadata.oidcOwners.load()).resolves.toEqual({ version: 0, owner: null });
  });
});
