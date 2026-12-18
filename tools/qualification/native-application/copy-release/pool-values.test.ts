import { describe, expect, it } from 'vitest';
import {
  acceptAdmitted,
  acceptPoolCase,
  acceptSmallPool,
  outputWaits,
  poolFacts,
  poolLedger,
  publicPoolCase,
} from './pool-values.js';
import { copyReleaseFact } from './values.js';
import { publicCase } from '../conformance/outcome.js';
import { publicFailure } from '../conformance/failure.js';
import { sourceCases } from '../conformance/cases.js';
import { POOL_OUTPUT_BYTES, RUN_OUTPUT_BYTES, poolPolicy } from './pool-policy.js';

const MiB = 1048576;
const ids = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000006${n}`);
const revision = 'a'.repeat(40);
const canary = 'PRIVATE_CANARY';
const ledgerInput = (retained = 2 * MiB + 300000) => ({
  poolOutputBytes: 8 * MiB,
  holds: ids.map((attemptId) => ({ attemptId, heldBytes: 8 * MiB, retainedBytes: retained })),
});
const fact = (attemptId: string, overrides: Record<string, unknown> = {}) => ({
  attemptId,
  releaseTable: true,
  releaseStates: ['cleaned'],
  backendTombstones: 0,
  cleanupReceipts: 1,
  holds: 1,
  agentTombstones: 0,
  ...overrides,
});
const passedRuns = () => ids.map(() => ({ state: 'finished', outcome: 'passed' }));
const results = () => ({
  poolCheck: 'released',
  runs: passedRuns(),
  queue: [
    { waiting: 'agent_admission', capacityBlockReason: 'output_unavailable' },
    { waiting: 'agent_admission', capacityBlockReason: null },
  ],
  ledger: ledgerInput(),
  copyRelease: { reads: 2, facts: ids.map((id) => fact(id)) },
  private: canary,
});

describe('copy-release pool case (decision 069)', () => {
  it('installs an output pool of exactly one run budget and changes nothing else', () => {
    const policy = poolPolicy({ cpuMillis: 4000, memoryBytes: 8192 * MiB });
    expect(POOL_OUTPUT_BYTES).toBe(RUN_OUTPUT_BYTES);
    expect(policy.agentPolicy.pool.outputBytes).toBe(POOL_OUTPUT_BYTES);
    expect(policy.installationValues.pool.outputBytes).toBe(POOL_OUTPUT_BYTES);
    expect(policy.agentPolicy.perRun.outputBytes).toBe(RUN_OUTPUT_BYTES);
    expect(policy.installationValues.runDefaults.budget.outputBytes).toBe(RUN_OUTPUT_BYTES);
    expect(policy.installationValues.perRunCeilings.outputBytes).toBe(RUN_OUTPUT_BYTES);
    expect(policy.engine.manifest.defaultBudget.outputBytes).toBe(RUN_OUTPUT_BYTES);
    expect(policy.agentPolicy.pool.stagingBytes).toBe(128 * MiB);
    expect(policy.engine.manifest.phases.find((phase) => phase.phase === 'collect')!.outputBytes).toBe(4 * MiB);
  });

  it('captures a closed ledger and refuses anything else', () => {
    expect(poolLedger(ledgerInput(), 3).holds).toHaveLength(3);
    expect(() => poolLedger(ledgerInput(), 2)).toThrow();
    expect(() => poolLedger({ ...ledgerInput(), extra: 1 }, 3)).toThrow();
    expect(() => poolLedger({ ...ledgerInput(), poolOutputBytes: 0 }, 3)).toThrow();
    const over = ledgerInput();
    over.holds[0]!.retainedBytes = over.holds[0]!.heldBytes + 1;
    expect(() => poolLedger(over, 3)).toThrow();
    const forged = ledgerInput();
    forged.holds[1]!.attemptId = canary;
    expect(() => poolLedger(forged, 3)).toThrow();
  });

  it('accepts a pool only when each unreleased copy would have kept the next run out', () => {
    expect(() => acceptSmallPool(poolLedger(ledgerInput(), 3))).not.toThrow();
    // A pool that holds a copy beside the next run proves nothing: run 3 was admitted early.
    const large = { ...ledgerInput(), poolOutputBytes: 16 * MiB };
    expect(() => acceptSmallPool(poolLedger(large, 3))).toThrow(/pool too large/);
    expect(() => acceptSmallPool(poolLedger({ ...ledgerInput(), poolOutputBytes: 10 * MiB }, 3))).not.toThrow();
    expect(() => acceptSmallPool(poolLedger({ ...ledgerInput(), poolOutputBytes: 11 * MiB }, 3))).toThrow();
    expect(() => acceptSmallPool(poolLedger(ledgerInput(0), 3))).toThrow(/pool too large/);
    expect(() => acceptSmallPool(poolLedger({ ...ledgerInput(), poolOutputBytes: 4 * MiB }, 3))).toThrow(
      /does not fit the empty pool/,
    );
  });

  it('fails when run 3 was never admitted or did not pass', () => {
    expect(() => acceptAdmitted(passedRuns(), 3)).not.toThrow();
    expect(() => acceptAdmitted(passedRuns().slice(0, 2), 3)).toThrow(/run 3 was never admitted/);
    const errored = passedRuns();
    errored[2] = { state: 'errored', outcome: 'failed' };
    expect(() => acceptAdmitted(errored, 3)).toThrow(/run 3 ended errored/);
  });

  it('requires every copy released for the same attempts the ledger read', () => {
    const verdict = (released: Record<string, unknown>[]) => () =>
      acceptPoolCase({
        ledger: poolLedger(ledgerInput(), 3),
        runs: passedRuns(),
        released: released.map(copyReleaseFact),
        expected: 3,
      });
    expect(verdict(ids.map((id) => fact(id)))).not.toThrow();
    expect(verdict([fact(ids[0]!), fact(ids[1]!), fact(ids[2]!, { releaseStates: ['pending'] })])).toThrow();
    expect(verdict([fact(ids[1]!), fact(ids[0]!), fact(ids[2]!)])).toThrow(/different attempts/);
    expect(verdict(ids.slice(0, 2).map((id) => fact(id)))).toThrow();
  });

  it('counts only output waits at agent admission', () => {
    expect(outputWaits(results().queue)).toBe(1);
    expect(outputWaits([{ waiting: 'slot', capacityBlockReason: 'output_unavailable' }])).toBe(0);
  });

  it('publishes closed facts without attempt IDs and nulls malformed evidence', () => {
    const facts = poolFacts(results());
    expect(facts).toMatchObject({
      check: 'released',
      outputWaits: 1,
      releaseReads: 2,
      ledger: { poolOutputBytes: 8 * MiB, blocking: [true, true] },
      copyRelease: { total: 3, cleaned: 3 },
    });
    expect(JSON.stringify(facts)).not.toMatch(/00000000-0000|PRIVATE_CANARY/);
    expect(publicPoolCase({ poolCheck: 'other' })).toBeNull();
    expect(publicPoolCase({ ...results(), ledger: { private: canary } })).toBeNull();
    expect(publicPoolCase({ poolCheck: 'admission', runs: [{ state: canary, outcome: canary }] })).toMatchObject({
      runs: [{ state: null, outcome: null }],
      ledger: null,
      copyRelease: null,
    });
    const large = results();
    large.ledger.poolOutputBytes = 16 * MiB;
    expect(() => poolFacts(large)).toThrow();
  });

  it('binds the case to the conformance outcome, failure projection and plan', () => {
    const input = {
      sourceRevision: revision,
      architecture: 'arm64',
      harnessNode: 'v24.22.3',
      status: 'passed',
      phase: 'pool-verdict',
      cleanupVerified: true,
      imageIds: Object.fromEntries(
        ['frontend', 'backend', 'agent', 'installer', 'engine', 'offline'].map((role) => [
          role,
          'sha256:' + 'c'.repeat(64),
        ]),
      ),
      results: results(),
    };
    expect(publicCase(input, 'copy-release-pool', revision, 'arm64').status).toBe('passed');
    expect(() => publicCase({ ...input, phase: 'runs' }, 'copy-release-pool', revision, 'arm64')).toThrow();
    const stalled = { ...input, status: 'failed', phase: 'runs', results: { poolCheck: 'admission', runs: [] } };
    const failure = publicFailure(stalled, 'copy-release-pool', revision, 'arm64');
    expect(failure).toMatchObject({ phase: 'runs', pool: { check: 'admission', runs: [] } });
    expect(JSON.stringify(publicFailure(input, 'copy-release-pool', revision, 'arm64'))).not.toContain(canary);
    expect(sourceCases('copy-release')).toEqual([
      { id: 'copy-release-pool', script: 'copy-release/pool-run.ts', args: [], timeoutMs: 900000 },
    ]);
  });
});
