import { expect, it } from 'vitest';
import type { LaunchSettlement, ReleaseEvidence, Scope } from '../../src/admission/index.js';
import type { Journal } from '../../src/journal/index.js';
import { configuration, digest, now, observation, reserved, scope } from '../admission/fixtures.js';
import { sourceFixture } from '../integration/source-fixture.js';

/**
 * The agent ledger the reverted `storage-stall` case (decision 052, #103) built, at a reduced scale:
 * a per-run output budget P in a 2P output pool, as the starter policy ships (64 MiB in 128 MiB).
 *
 * - With the 2 s stop the case had one finished run on the agent: the long run, stopped with
 *   `artifact_incomplete`, whose uncollected hold counts its whole budget P. The queued run's P
 *   fits beside it exactly.
 * - The #103 case added a survivor that finishes passed first. Its sealed copy still counts its
 *   verified bytes plus late history (manual retention keeps it), so P + survivor + P no longer
 *   fits 2P: the agent defers the queued run with `output_unavailable` for as long as both copies
 *   are kept, and the backend shows it `dispatching` with its capacity charged.
 * - The fixed case gives the survivor and the queued run P / 8 (8 MiB beside the 64 MiB default):
 *   P + P/8 + P/8 fits 2P whatever the survivor wrote.
 */
const f = sourceFixture();
const MIB = 1_048_576;
const P = 4 * MIB;
const POOL = 2 * P;
const STAGING = 100_000_000;

async function configure(journal: Journal, at: number): Promise<void> {
  const config = configuration();
  config.pool.outputBytes = POOL;
  config.perRun.outputBytes = P;
  config.pool.stagingBytes = STAGING;
  config.perRun.stagingBytes = STAGING;
  const observed = observation(at);
  observed.capacity.outputBytes = POOL;
  observed.capacity.stagingBytes = STAGING;
  observed.freeDiskBytes = 4 * STAGING;
  await journal.admission({ kind: 'configure', configuration: config });
  await journal.admission({ kind: 'observe', observation: observed });
}
/** Stops and releases an admitted attempt with failed collection: an uncollected, unsealed hold. */
async function releaseUncollected(journal: Journal, key: Scope, at: number): Promise<void> {
  const claim = await journal.admission({ kind: 'claimCreate', key, specDigest: digest });
  if (!('token' in claim)) throw new Error('expected create claim');
  const binding = { key, createToken: claim.token, specDigest: digest, runtimeId: 'synthetic-long-run' };
  await journal.admission({ kind: 'bindRuntime', ...binding });
  const settlement: LaunchSettlement = {
    authority: 'supervisor',
    ...binding,
    epoch: 0,
    startToken: null,
    disposition: 'retired',
    settledAt: at + 1,
    evidenceId: 'synthetic-long-settled',
  };
  await journal.admission({ kind: 'settleLaunch', settlement });
  const evidence: ReleaseEvidence = {
    authority: 'supervisor',
    ...binding,
    launch: { epoch: 0, startToken: null, settlementId: settlement.evidenceId },
    runtime: { state: 'stopped', source: 'supervisor', observedAt: at + 2, evidenceId: 'synthetic-long-stopped' },
    collection: { state: 'failed', observedAt: at + 2, evidenceId: 'synthetic-long-collection-failed' },
  };
  expect(reserved(await journal.admission({ kind: 'release', evidence })).status).toBe('released');
}
async function longRunStopped(journal: Journal, at: number, ordinal: number): Promise<void> {
  const long = f.job(3);
  long.budget.outputBytes = P;
  await f.enqueue(journal, long, at);
  reserved(await f.admit(journal, long, at, ordinal));
  await releaseUncollected(journal, scope(long), at);
}
async function offeredRun(journal: Journal, at: number, ordinal: number, budget = P) {
  const offered = f.job(4);
  offered.budget.outputBytes = budget;
  await f.enqueue(journal, offered, at);
  return f.admit(journal, offered, at, ordinal);
}

it('2 s stop: the queued run fits beside the one uncollected long run', async () => {
  const journal = await f.configured(f.path());
  const at = now + 10;
  await configure(journal, at);
  await longRunStopped(journal, at, 1);
  await configure(journal, at + 5);
  expect(reserved(await offeredRun(journal, at + 5, 2)).status).toBe('charged');
  await f.close(journal);
});

it('#103 case: a kept survivor copy leaves the queued run deferred with output_unavailable', async () => {
  // The survivor: admitted, run, collected and delivered (a sealed source), then kept.
  const survivor = await f.prepare(P, POOL);
  const { journal } = survivor;
  const at = now + 10;
  await configure(journal, at);
  await longRunStopped(journal, at, 2);
  await configure(journal, at + 5);
  expect(await offeredRun(journal, at + 5, 3)).toMatchObject({ kind: 'defer', reason: 'output_unavailable' });
  await f.close(journal);
});

it('#103 case control: the survivor copy alone leaves room for the queued run', async () => {
  const survivor = await f.prepare(P, POOL);
  const { journal } = survivor;
  const at = now + 10;
  await configure(journal, at);
  expect(reserved(await offeredRun(journal, at, 2)).status).toBe('charged');
  await f.close(journal);
});

it('fixed case: a small survivor and queued run fit beside the uncollected long run', async () => {
  const small = P / 8;
  const survivor = await f.prepare(small, POOL);
  const { journal } = survivor;
  const at = now + 10;
  await configure(journal, at);
  await longRunStopped(journal, at, 2);
  await configure(journal, at + 5);
  expect(reserved(await offeredRun(journal, at + 5, 3, small)).status).toBe('charged');
  await f.close(journal);
});
