import { expect, it } from 'vitest';
import { ProvisionError } from '../types.js';
import { explainUpgradeRequired, RESTORE_PREVIOUS, RolledBackError, rolledBackHint, withRestore } from '../compose/previous.js';
import { prepared, setup } from './upgrade-fixture.js';

it('names the one command that starts the previous release on every rolled-back result', () => {
  expect(RESTORE_PREVIOUS).toBe('docker compose -f docker-compose.previous.yml up -d --no-build');
  expect(withRestore({ installationId: null, status: 'rolled_back' })).toEqual({
    installationId: null,
    status: 'rolled_back',
    restore: RESTORE_PREVIOUS,
  });
  for (const status of ['none', 'unchanged', 'awaiting_activation', 'activated', 'recovery_required'])
    expect(withRestore({ status })).not.toHaveProperty('restore');
  expect(rolledBackHint).toContain(RESTORE_PREVIOUS);
});

it('explains upgrade_required at startup after a rollback, and only then', async () => {
  const e = await setup();
  const required = new ProvisionError('upgrade_required');
  // No upgrade yet: the ordinary hint (prepare an upgrade) stays.
  await expect(explainUpgradeRequired(e.outside, e.root, required)).rejects.toBe(required);
  await prepared(e);
  await expect(explainUpgradeRequired(e.outside, e.root, required)).rejects.toBe(required);
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back' });
  const explained = await explainUpgradeRequired(e.outside, e.root, required).catch((error: unknown) => error);
  expect(explained).toBeInstanceOf(RolledBackError);
  expect(explained).toMatchObject({ code: 'upgrade_required', cause: required });
  const other = new ProvisionError('recovery_required');
  await expect(explainUpgradeRequired(e.outside, e.root, other)).rejects.toBe(other);
});
