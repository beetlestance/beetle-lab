import { describe, expect, it } from 'vitest';
import type { StoredAutomationToken } from '../../src/ports/automation-token.js';
import { DIALECTS, dialectFixture, requirePostgresInCi } from './dialects.js';

const token: StoredAutomationToken = { tokenSha256: 'B'.repeat(43), createdAt: '2026-12-17T08:00:00.000Z' };

requirePostgresInCi();
describe.each(DIALECTS)('the automation token (decision 059) conforms on %s', (dialect) => {
  const fixture = dialectFixture(dialect);

  it('starts empty, writes by compare-and-swap, clears without deleting the row and survives a restart', async () => {
    const path = fixture.path();
    let metadata = await fixture.open(path);
    await expect(metadata.automationTokens.load()).resolves.toEqual({ version: 0, token: null });
    await expect(metadata.automationTokens.save(0, token)).resolves.toEqual({ version: 1, token });
    // A replayed save whose write committed answers its own result; another stale one conflicts.
    await expect(metadata.automationTokens.save(0, token)).resolves.toEqual({ version: 1, token });
    await expect(metadata.automationTokens.save(0, { ...token, tokenSha256: 'C'.repeat(43) })).rejects.toMatchObject({
      code: 'conflict',
    });
    await expect(metadata.automationTokens.save(1, null)).resolves.toEqual({ version: 2, token: null });
    await fixture.close(metadata);
    metadata = await fixture.open(path);
    await expect(metadata.automationTokens.load()).resolves.toEqual({ version: 2, token: null });
  });

  it('refuses a malformed token before storage', async () => {
    const metadata = await fixture.open();
    for (const value of [
      { ...token, tokenSha256: 'short' },
      { ...token, tokenSha256: '+'.repeat(43) },
      { ...token, createdAt: 'yesterday' },
      { ...token, extra: 1 },
    ])
      await expect(metadata.automationTokens.save(0, value as StoredAutomationToken)).rejects.toMatchObject({
        code: 'invalid_input',
      });
    await expect(metadata.automationTokens.load()).resolves.toEqual({ version: 0, token: null });
  });
});
