/**
 * Pure verdict of the `copy-release` release case (decision 069): three runs in sequence on an
 * agent whose output pool cannot hold an earlier run's unreleased copy beside the next run.
 */
import assert from 'node:assert/strict';
import { acceptReleased, copyReleaseFact, publicCopyRelease } from './values.js';
import type { CopyReleaseFact, QueueSample } from './values.js';

/** One attempt's hold as admission would count it before its copy was released. */
export interface PoolHold {
  readonly attemptId: string;
  /** The run's immutable output budget. */
  readonly heldBytes: number;
  /** What an unreleased copy charges (sealed: verified bytes plus late history, at most heldBytes). */
  readonly retainedBytes: number;
}
export interface PoolLedger {
  readonly poolOutputBytes: number;
  readonly holds: readonly PoolHold[];
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GiB = 1073741824;
const bytes = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 64 * GiB;

/** Closed capture of the offline ledger (pool-ledger.ts); anything else fails the case. */
export function poolLedger(input: unknown, runs: number): PoolLedger {
  assert(input !== null && typeof input === 'object' && !Array.isArray(input));
  const row = input as Record<string, unknown>;
  assert.deepEqual(Object.keys(row).sort(), ['holds', 'poolOutputBytes']);
  assert(bytes(row.poolOutputBytes) && row.poolOutputBytes > 0);
  assert(Array.isArray(row.holds) && row.holds.length === runs);
  const holds = row.holds.map((value: unknown) => {
    assert(value !== null && typeof value === 'object' && !Array.isArray(value));
    const hold = value as Record<string, unknown>;
    assert.deepEqual(Object.keys(hold).sort(), ['attemptId', 'heldBytes', 'retainedBytes']);
    assert(typeof hold.attemptId === 'string' && uuid.test(hold.attemptId));
    assert(bytes(hold.heldBytes) && hold.heldBytes > 0 && bytes(hold.retainedBytes));
    assert(hold.retainedBytes <= hold.heldBytes);
    return Object.freeze({ attemptId: hold.attemptId, heldBytes: hold.heldBytes, retainedBytes: hold.retainedBytes });
  });
  return Object.freeze({ poolOutputBytes: row.poolOutputBytes, holds: Object.freeze(holds) });
}

/**
 * The pool proves something only if every earlier copy, left unreleased, would have kept the next
 * run out: copy i's retained bytes plus run i+1's budget exceed the pool. Each run must still fit
 * the empty pool on its own, or release could never have admitted it.
 */
export function acceptSmallPool(ledger: PoolLedger): void {
  const { poolOutputBytes: pool, holds } = ledger;
  holds.forEach((hold, index) => {
    assert(hold.heldBytes <= pool, `run ${index + 1} does not fit the empty pool`);
    const next = holds[index + 1];
    if (!next) return;
    assert(
      hold.retainedBytes > 0 && hold.retainedBytes > pool - next.heldBytes,
      `pool too large: run ${index + 2} fits beside copy ${index + 1} unreleased`,
    );
  });
}

/** Every run finished passed in order: release freed the pool for runs 2 and 3. */
export function acceptAdmitted(runs: readonly { state: string; outcome: string | null }[], expected: number): void {
  assert.equal(runs.length, expected, `run ${runs.length + 1} was never admitted`);
  runs.forEach((run, index) => {
    assert.equal(run.state, 'finished', `run ${index + 1} ended ${run.state}`);
    assert.equal(run.outcome, 'passed', `run ${index + 1} outcome ${String(run.outcome)}`);
  });
}

/** Queue samples of later runs that waited at agent admission for output space. */
export function outputWaits(samples: readonly QueueSample[]): number {
  return samples.filter(
    (sample) => sample.waiting === 'agent_admission' && sample.capacityBlockReason === 'output_unavailable',
  ).length;
}

/** The whole verdict once the services are stopped: ledger, admission, then every release. */
export function acceptPoolCase(input: {
  ledger: PoolLedger;
  runs: readonly { state: string; outcome: string | null }[];
  released: readonly CopyReleaseFact[];
  expected: number;
}): void {
  acceptSmallPool(input.ledger);
  acceptAdmitted(input.runs, input.expected);
  assert.equal(input.released.length, input.expected);
  assert.deepEqual(
    input.released.map((fact) => fact.attemptId),
    input.ledger.holds.map((hold) => hold.attemptId),
    'ledger and release facts name different attempts',
  );
  input.released.forEach(acceptReleased);
}

const checks = ['admission', 'ledger', 'settle', 'released'] as const;
const states = ['queued', 'active', 'finished', 'cancelled', 'errored'];
const outcomes = ['passed', 'failed'];
function publicRun(value: unknown) {
  const run = (value ?? {}) as { state?: unknown; outcome?: unknown };
  return {
    state: states.find((word) => word === run.state) ?? null,
    outcome: outcomes.find((word) => word === run.outcome) ?? null,
  };
}
function publicLedger(input: unknown) {
  if (input === undefined) return null;
  const ledger = poolLedger(input, 3);
  const pool = ledger.poolOutputBytes;
  return {
    poolOutputBytes: pool,
    runOutputBytes: ledger.holds.map((hold) => hold.heldBytes),
    retainedBytes: ledger.holds.map((hold) => hold.retainedBytes),
    blocking: ledger.holds.slice(1).map((next, index) => ledger.holds[index]!.retainedBytes > pool - next.heldBytes),
  };
}
function publicRelease(input: unknown, check: (typeof checks)[number]) {
  if (input === undefined) return { copyRelease: null, releaseReads: null };
  const word = check === 'admission' || check === 'ledger' ? 'released' : check;
  const release = publicCopyRelease({ copyReleaseCheck: word, queue: [], copyRelease: input });
  assert(release?.facts);
  return { copyRelease: release.facts, releaseReads: release.reads };
}
/**
 * Closed public facts of the case, passed or failed: the check in progress, pool and budgets,
 * which copies would have blocked their successor, run outcomes, output waits and release
 * counts. No attempt ID, path or message leaves; anything malformed is null.
 */
export function publicPoolCase(results: Record<string, unknown>) {
  try {
    const check = checks.find((word) => word === results.poolCheck);
    if (!check) return null;
    const runs = Array.isArray(results.runs) ? results.runs.slice(0, 3) : [];
    const queue = Array.isArray(results.queue) ? (results.queue as QueueSample[]).slice(0, 1024) : [];
    return {
      check,
      runs: runs.map(publicRun),
      outputWaits: outputWaits(queue),
      ledger: publicLedger(results.ledger),
      ...publicRelease(results.copyRelease, check),
    };
  } catch {
    return null;
  }
}

/** Facts of a passing run, re-checked from the private report before they are published. */
export function poolFacts(results: Record<string, unknown>) {
  const ledger = poolLedger(results.ledger, 3);
  const copyRelease = results.copyRelease as { facts?: unknown } | undefined;
  assert(copyRelease && Array.isArray(copyRelease.facts));
  const released = copyRelease.facts.map(copyReleaseFact);
  assert(Array.isArray(results.runs));
  acceptPoolCase({ ledger, runs: results.runs as { state: string; outcome: string | null }[], released, expected: 3 });
  const facts = publicPoolCase({ ...results, poolCheck: 'released' });
  assert(facts);
  return facts;
}
