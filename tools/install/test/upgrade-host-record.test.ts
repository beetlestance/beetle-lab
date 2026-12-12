import { expect, it } from 'vitest';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readUpgradeHostRecord } from '../../../app/src/bootstrap/upgrade-host-record.js';
import { releaseIdentity } from '../src/release.js';
import { prepared, setup } from './upgrade-fixture.js';

it('records the prepared operation for the backend, then its activation', async () => {
  const e = await setup();
  const backendData = e.installed.paths.backendData;
  expect(await readUpgradeHostRecord(backendData)).toBeNull();
  const result = await prepared(e);
  const backupPath = join(e.outside, 'upgrade', result.operationId!, 'backup');
  const awaiting = await readUpgradeHostRecord(backendData);
  expect(awaiting).toMatchObject({
    operationId: result.operationId,
    state: 'awaiting_activation',
    from: releaseIdentity.release,
    to: releaseIdentity.release,
    backupPath,
    cause: null,
    failedStep: null,
  });
  expect((await stat(join(backupPath, 'manifest.json'))).isFile()).toBe(true);
  expect(await e.run('activate')).toMatchObject({ status: 'activated' });
  expect(await readUpgradeHostRecord(backendData)).toMatchObject({
    operationId: result.operationId,
    state: 'activated',
    health: awaiting!.health,
  });
});

it('records an administrator rollback in the restored root', async () => {
  const e = await setup();
  const result = await prepared(e);
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back' });
  expect(await readUpgradeHostRecord(e.installed.paths.backendData)).toMatchObject({
    operationId: result.operationId,
    state: 'rolled_back',
    cause: 'administrator',
    failedStep: null,
  });
});
