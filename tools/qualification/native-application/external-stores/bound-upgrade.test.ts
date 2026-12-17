import { beforeEach, expect, it, vi } from 'vitest';
import type { Fixture } from '../compose/fixture.js';
import { Recorder } from './recorder.js';
import type { BoundCase, BoundStore, SourceStack } from './bound-upgrade.js';

// The public API and Docker evidence are the native profile's; here only the case order is under test.
const calls: string[] = [];
vi.mock('./runs.js', () => {
  let runs = 0;
  return {
    session: async () => ({ installation: { id: 'installation-1' } }),
    suite: async () => ({}),
    startRun: async () => ({ id: `run-${++runs}` }),
    settled: async (_client: unknown, run: unknown) => run,
    artefacts: async () => [{ artifactId: 'a', kind: 'summary', bytes: 3, sha256: 'x' }],
    download: async (_client: unknown, run: { id: string }) => {
      calls.push(`download ${run.id}`);
      return 3;
    },
  };
});
vi.mock('../compose/evidence.js', () => ({
  captureContainers: async () => {
    calls.push('capture');
    return [];
  },
  writeFailureEvidence: async () => calls.push('failure-evidence'),
  failureText: () => ({}),
}));
const { boundUpgradeCases } = await import('./bound-upgrade.js');

beforeEach(() => {
  calls.length = 0;
});

function source(): SourceStack {
  return {
    version: '2.4.0',
    pull: () => void calls.push('source pull'),
    compose: (...command: string[]) => (calls.push(`source ${command[0]}`), ''),
    composeWithin: () => '',
  };
}
function store(overrides: Partial<BoundStore> = {}): BoundStore {
  let operations = 0;
  let operation = '';
  return {
    f: { root: '/evidence', origin: 'http://127.0.0.1:1' } as Fixture,
    script: 'external-test',
    openSource: async () => source(),
    compose: (...command) => (calls.push(`candidate ${command[0]}`), ''),
    setup(...args) {
      calls.push(`setup ${args.join(' ')}`);
      if (args.length === 1) operation = `op-${++operations}`;
      const status = { 1: 'awaiting_activation', 2: args[1] === 'rollback' ? 'rolled_back' : 'activated' }[args.length];
      return { status: status!, operationId: operation, restore: 'docker compose -f docker-compose.previous.yml' };
    },
    binding: async (operationId) => (calls.push(`binding ${operationId ?? 'source'}`), 'marker'),
    holds: async (_client, runs, operationId) => (calls.push(`holds ${runs.length} ${operationId ?? 'source'}`), 1),
    close: async () => calls.push('close'),
    ...overrides,
  };
}

it('rolls back to the bound source, then activates the candidate over the same binding', async () => {
  const record = new Recorder<BoundCase>();
  await boundUpgradeCases(store(), record);
  expect(record.results['bound-upgrade-rollback']).toMatchObject({
    status: 'passed',
    facts: { source: '2.4.0', runs: 2, bytes: 3, held: 1 },
  });
  expect(record.results['bound-upgrade']).toMatchObject({ status: 'passed', facts: { runs: 3, bytes: 6 } });
  expect(calls).toEqual([
    ...['source pull', 'source up', 'download run-1', 'binding source', 'holds 1 source', 'source down'],
    ...['setup upgrade', 'setup upgrade rollback'],
    ...['source up', 'download run-1', 'binding source', 'holds 2 source', 'source down'],
    ...['setup upgrade', 'setup upgrade activate', 'candidate up'],
    ...['download run-1', 'download run-2', 'binding op-2', 'holds 3 op-2', 'candidate down'],
    ...['capture', 'source down', 'close'],
  ]);
  expect(record.cleanupVerified(1)).toBe(true);
});

it('fails the rollback case when the binding moved, and never reaches activation', async () => {
  const record = new Recorder<BoundCase>();
  let reads = 0;
  const moved = store({ binding: async () => (++reads === 1 ? 'marker' : 'another') });
  await expect(boundUpgradeCases(moved, record)).rejects.toThrow(/rollback changed the store binding/u);
  expect(record.results['bound-upgrade-rollback']?.status).toBe('failed');
  expect(record.results['bound-upgrade']).toBeUndefined();
  expect(calls).toContain('failure-evidence');
  expect(calls.slice(-3)).toEqual(['capture', 'source down', 'close']);
});

it('fails the first case, never the profile startup, when the source cannot bind the store', async () => {
  const record = new Recorder<BoundCase>();
  const old = store({ openSource: () => Promise.reject(Error('cannot create an installation bound to postgres')) });
  await expect(boundUpgradeCases(old, record)).rejects.toThrow(/bound to postgres/u);
  expect(record.results['bound-upgrade-rollback']?.status).toBe('failed');
  // No source stack was opened: cleanup closes only the candidate project.
  expect(calls).toEqual(['failure-evidence', 'capture', 'close']);
  expect(record.cleanupVerified(1)).toBe(true);
});

it('refuses an activation that reuses the rolled-back operation', async () => {
  const record = new Recorder<BoundCase>();
  const reused = store();
  const setup = reused.setup.bind(reused);
  reused.setup = (...args) => ({ ...setup(...args), operationId: 'op-same' });
  await expect(boundUpgradeCases(reused, record)).rejects.toThrow();
  expect(record.results['bound-upgrade-rollback']?.status).toBe('passed');
  expect(record.results['bound-upgrade']?.status).toBe('failed');
});
