import { expect, it } from 'vitest';
import { AgentStatusBoard, getInstallationStatus } from '../../src/application/installation-status/index.js';
import type { AgentFacts, InstallationStatusReader, PoolUsageFacts } from '../../src/ports/installation-status.js';

const digest = `sha256:${'a'.repeat(64)}`;
const usage: PoolUsageFacts = {
  pool: {
    slots: { used: 0, runs: 0, exports: 0, configured: 4, effective: 4 },
    reservedCpuMillis: 0,
    reservedMemoryBytes: 0,
    poolCpuMillis: 4000,
    poolMemoryBytes: 8192,
    queuedRuns: 0,
    queuedExports: 0,
  },
  storage: { chargedBytes: 0, allocationBytes: 1000, reserveBytes: 100 },
};
const reader = { poolUsage: () => Promise.resolve(usage) } as unknown as InstallationStatusReader;
const pool = (cpuMillis: number) => ({ cpuMillis, memoryBytes: 8192 });

it('shows the agent policy with ISO receipt times, and nothing when the agent reports none', async () => {
  const board = new AgentStatusBoard([{ profileId: 'standard', imageDigest: digest }]);
  const base: AgentFacts = {
    observedAtMs: 1000,
    daemon: { cpuMillis: 8000, memoryBytes: 16384 },
    stagingFreeBytes: 5000,
    backendDisk: { totalBytes: 9000, availableBytes: 7000 },
    imageDigests: [digest],
  };
  board.record({ kind: 'ready', checkedAtMs: 1000, facts: base });
  expect((await getInstallationStatus({ reader, agent: board.snapshot(), nowMs: 1000 })).pool).not.toHaveProperty('policy');
  const latest = {
    requestId: '11111111-1111-4111-8111-111111111111',
    version: 2,
    pool: pool(2000),
    state: 'pending' as const,
    requestedAtMs: Date.UTC(2026, 0, 1),
  };
  const capacityPolicy = { version: 2, baseline: pool(1000), adopted: pool(4000), latest };
  board.record({ kind: 'ready', checkedAtMs: 2000, facts: { ...base, observedAtMs: 2000, capacityPolicy } });
  const status = await getInstallationStatus({ reader, agent: board.snapshot(), nowMs: 2000 });
  expect(status.pool.policy).toEqual({
    version: 2,
    installed: pool(1000),
    adopted: pool(4000),
    latest: {
      requestId: latest.requestId,
      version: 2,
      pool: pool(2000),
      state: 'pending',
      reason: null,
      requestedAt: '2026-01-01T00:00:00.000Z',
      decidedAt: null,
    },
  });
});
