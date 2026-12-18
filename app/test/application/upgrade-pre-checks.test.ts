import { expect, it } from 'vitest';
import { validateApi } from '@beetle/contracts/api';
import { getUpgradeStatus } from '../../src/application/installation-status/index.js';
import type { InstallationStatusReader, PoolUsageFacts } from '../../src/ports/installation-status.js';
import type { MetadataUpgradePath } from '../../src/domain/upgrade-checks/index.js';

// Decision 071: getUpgradeStatus reports the checks the upgrade would otherwise fail on, before
// anything stops: free space for the safe copy and the path of the metadata step.
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const usage = (chargedBytes: number): PoolUsageFacts => ({
  pool: {
    slots: { used: 0, runs: 0, exports: 0, configured: 4, effective: 4 },
    reservedCpuMillis: 0,
    reservedMemoryBytes: 0,
    poolCpuMillis: 4000,
    poolMemoryBytes: 8192,
    queuedRuns: 0,
    queuedExports: 0,
  },
  storage: { chargedBytes, allocationBytes: 100 * GiB, reserveBytes: GiB },
});
interface Options {
  charged?: number;
  free?: number | null;
  path?: MetadataUpgradePath | 'fails' | 'absent';
}
function reader({ charged = 10 * GiB, free = 20 * GiB, path = 'sealed_copy' }: Options): InstallationStatusReader {
  return {
    poolUsage: () => Promise.resolve(usage(charged)),
    unfinishedWork: () => Promise.resolve({ runs: 0, exports: 0, uploads: 0, removals: 0 }),
    runQueue: () => Promise.reject(new Error('not read')),
    dataRoot: () => (free === null ? null : { totalBytes: 100 * GiB, availableBytes: free }),
    ...(path === 'absent'
      ? {}
      : {
          metadataUpgradePath: () =>
            path === 'fails' ? Promise.reject(new Error('synthetic store failure')) : Promise.resolve({ path }),
        }),
  };
}
const read = async (options: Options) => {
  const status = await getUpgradeStatus({
    reader: reader(options),
    agent: null,
    facts: { release: '3.0.0', floor: '2.0.2', metadataSchema: 55 },
    gate: { phase: () => 'open', operationId: () => null, host: () => null },
    nowMs: 1000,
  });
  expect(validateApi('UpgradeStatus', status).ok).toBe(true);
  return status.preChecks!;
};

it('passes the space check when free space holds the copy plus 10 %', async () => {
  expect((await read({ charged: 10 * GiB, free: 11 * GiB })).space).toEqual({
    outcome: 'pass',
    code: null,
    requiredBytes: 11 * GiB,
  });
});

it('refuses insufficient_space below the copy plus its margin', async () => {
  expect((await read({ charged: 10 * GiB, free: 11 * GiB - 1 })).space).toEqual({
    outcome: 'refused',
    code: 'insufficient_space',
    requiredBytes: 11 * GiB,
  });
  // A small installation still needs the 256 MiB minimum margin.
  expect((await read({ charged: MiB, free: 200 * MiB })).space).toMatchObject({
    outcome: 'refused',
    requiredBytes: 257 * MiB,
  });
});

it('leaves the space check unknown, never pass, while free space is unknown', async () => {
  expect((await read({ free: null })).space).toMatchObject({ outcome: 'unknown', code: null });
});

it('reports SQLite metadata in the sealed copy, rolled back automatically', async () => {
  expect((await read({ path: 'sealed_copy' })).metadata).toEqual({
    outcome: 'pass',
    path: 'sealed_copy',
    rollback: 'automatic',
  });
});

it('reports a PostgreSQL schema copy with CREATE, and in place with the operator backup without it', async () => {
  expect((await read({ path: 'schema_copy' })).metadata).toEqual({
    outcome: 'pass',
    path: 'schema_copy',
    rollback: 'automatic',
  });
  expect((await read({ path: 'in_place' })).metadata).toEqual({
    outcome: 'pass',
    path: 'in_place',
    rollback: 'operator_backup',
  });
});

it('leaves the metadata check unknown when the store fails to answer or cannot be asked', async () => {
  const unknown = { outcome: 'unknown', path: null, rollback: null };
  expect((await read({ path: 'fails' })).metadata).toEqual(unknown);
  expect((await read({ path: 'absent' })).metadata).toEqual(unknown);
});
