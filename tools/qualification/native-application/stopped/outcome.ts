/** Closed public projection of a private stopped-run outcome; nothing private or free-form leaves. */
import assert from 'node:assert/strict';
import { record } from '../../resources/values.js';
import { daemonEnvironment } from '../compose/fixture.js';
import { sourceOnlyCases, stoppedBounds, stoppedCases } from './cases.js';
import { acceptCase } from './expect.js';
import { acceptCustody } from './custody.js';
import type { CustodyFact } from './custody.js';
import { LIVE_READS } from './measure.js';

const imageRoles = ['frontend', 'backend', 'agent', 'installer', 'engine', 'offline'];
function integer(input: unknown, maximum: number, minimum = 0): number {
  assert(typeof input === 'number' && Number.isSafeInteger(input) && input >= minimum && input <= maximum);
  return input;
}
const sizes = (input: unknown) => {
  assert(Array.isArray(input) && input.length <= 1);
  return input.map((value) => integer(value, stoppedBounds.historyBytes + 256, 1));
};

function custody(input: unknown, id: string): CustodyFact {
  const row = record(input);
  assert.equal(row.id, id);
  return {
    id,
    receipts: integer(row.receipts, 1),
    closures: integer(row.closures, 1),
    agentHistoryBytes: sizes(row.agentHistoryBytes),
    agentChargedBytes: sizes(row.agentChargedBytes),
    backendHistoryBytes: sizes(row.backendHistoryBytes),
  };
}

/** While the abort is installed the run stays unrefunded at or above its 8 MiB reservation. */
function faultWindow(input: unknown) {
  const row = record(input);
  assert(integer(row.windowMs, 60000) >= 20000 && row.finalised === false);
  assert(row.closures === 0 && row.observations === 0);
  const unrefundedBytes = row.unrefundedBytes === null ? null : integer(row.unrefundedBytes, 9007199254740991, 8388608);
  return { windowMs: Number(row.windowMs), finalised: false, unrefundedBytes, closures: 0, observations: 0 };
}

function reaped(input: unknown) {
  assert(Array.isArray(input) && input.length >= 1 && input.length <= 2);
  return input.map((value) => {
    const row = record(value);
    assert.equal(row.remaining, 0);
    return { reapedMs: integer(row.reapedMs, 240000) };
  });
}

function cases(results: Record<string, unknown>) {
  const rows = results.cases;
  const facts = results.custody;
  assert(Array.isArray(rows) && rows.length === stoppedCases.length);
  assert(Array.isArray(facts) && facts.length === stoppedCases.length);
  const accepted = stoppedCases.map((c, index) => {
    const raw = record(rows[index]);
    const accepted = acceptCase(c, raw);
    const fact = custody(facts[index], c.id);
    acceptCustody(
      fact,
      c.history !== 'absent',
      c.id === 'engine-stop',
      accepted.history.status === 200 ? accepted.history.bytes : null,
    );
    const retainedLogicalBytes = integer(raw.retainedLogicalBytes, 9007199254740991);
    return {
      ...accepted,
      retainedLogicalBytes,
      custody: fact,
      ...(c.fault === 'journal-abort' ? { faultWindow: faultWindow(raw.faultWindow) } : {}),
    };
  });
  committedWithin(accepted);
  return accepted;
}

/**
 * The abort window proves a rollback only if the agent would otherwise have committed within it:
 * it must exceed every other agent-restart case's restart-to-finalisation time.
 */
function committedWithin(
  rows: { down: string | null; fault: string | null; finalisedMs: number; faultWindow?: { windowMs: number } }[],
) {
  const window = rows.find((row) => row.faultWindow)!.faultWindow!.windowMs;
  const others = rows.filter((row) => row.down === 'agent' && row.fault !== 'journal-abort');
  assert(
    others.length > 0 && others.every((row) => row.finalisedMs < window),
    'Abort window shorter than a normal commit',
  );
}

function liveRead(input: unknown) {
  const row = record(input);
  assert.equal(row.status, 200);
  const durationMs = integer(row.durationMs, stoppedBounds.readMs);
  const readCpuNanos = integer(row.readCpuNanos, stoppedBounds.readCpuNanos);
  const quietCpuNanos = integer(row.quietCpuNanos, stoppedBounds.readCpuNanos);
  const quietMs = integer(row.quietMs, 10000, 900);
  return {
    durationMs,
    bytes: integer(row.bytes, stoppedBounds.historyBytes, 1),
    windows: integer(row.windows, 65536, 1),
    archiveBytes: integer(row.archiveBytes, stoppedBounds.archiveBytes, 1),
    readCpuNanos,
    attributedCpuNanos: Math.max(0, Math.round(readCpuNanos - (quietCpuNanos * durationMs) / quietMs)),
  };
}

function cost(results: Record<string, unknown>, rows: ReturnType<typeof cases>) {
  const reads = record((results.cases as unknown[])[0]).liveReads;
  assert(Array.isArray(reads) && reads.length === LIVE_READS);
  const live = reads.map(liveRead);
  const retained = rows.filter((row) => row.history.status === 200);
  assert(retained.length > 0);
  const max = (values: number[]) => Math.max(...values);
  return {
    historyBytesPerAttempt: {
      maximum: max(retained.map((row) => row.history.bytes)),
      limit: stoppedBounds.historyBytes,
    },
    agentChargedBytesPerAttempt: {
      maximum: max(retained.flatMap((row) => row.custody.agentChargedBytes)),
      limit: stoppedBounds.historyBytes + 256,
    },
    archiveBytesAtStop: {
      maximum: max(retained.map((row) => row.history.archiveBytes!)),
      limit: stoppedBounds.archiveBytes,
    },
    retainedLogicalBytesPerRun: { maximum: max(rows.map((row) => row.retainedLogicalBytes)) },
    liveHistoryRead: {
      reads: live,
      maximumMs: max(live.map((row) => row.durationMs)),
      limitMs: stoppedBounds.readMs,
      maximumAgentCpuNanos: max(live.map((row) => row.readCpuNanos)),
      limitAgentCpuNanos: stoppedBounds.readCpuNanos,
    },
  };
}

function deletion(input: unknown) {
  const row = record(input);
  assert(row.id === 'engine-stop' && row.state === 'completed' && row.step === 'withdrawn');
  assert.deepEqual(row.history, { status: 404, code: 'not_found' });
  return {
    case: 'engine-stop',
    state: 'completed',
    refundedLogicalBytes: integer(row.refundedLogicalBytes, 9007199254740991, 1),
    history: 404,
  };
}

function images(input: unknown) {
  const ids = record(input);
  return Object.fromEntries(
    imageRoles.map((role) => {
      const id = ids[role];
      assert(typeof id === 'string' && /^sha256:[a-f0-9]{64}$/.test(id));
      return [role, id];
    }),
  );
}

function environment(input: unknown) {
  const row = record(input);
  return daemonEnvironment({
    NCPU: row.cpus,
    MemTotal: row.memoryBytes,
    ServerVersion: row.dockerVersion,
    KernelVersion: row.kernelVersion,
    CgroupVersion: row.cgroupVersion,
  });
}

export function publicStoppedOutcome(input: unknown, expectedRevision: string) {
  assert(/^[a-f0-9]{40}$/.test(expectedRevision));
  const source = record(input);
  assert(source.format === 'beetle-stopped-runs' && source.version === 1);
  assert.equal(source.sourceRevision, expectedRevision);
  assert(source.architecture === 'amd64' || source.architecture === 'arm64');
  assert(typeof source.harnessNode === 'string' && /^v24\.[0-9]+\.[0-9]+$/.test(source.harnessNode));
  assert(source.status === 'passed' && source.phase === 'custody' && source.cleanupVerified === true);
  const results = record(source.results);
  const rows = cases(results);
  return {
    format: 'beetle-stopped-runs',
    version: 1,
    scope: 'packaged-stopped-runs',
    status: 'passed',
    sourceRevision: expectedRevision,
    architecture: source.architecture,
    harnessNode: source.harnessNode,
    imageIds: images(source.imageIds),
    environment: environment(source.environment),
    elapsedMs: integer(source.elapsedMs, 3600000, 1),
    cleanupVerified: true,
    cases: rows,
    reaper: reaped(results.reaped),
    deletion: deletion(results.deletion),
    cost: cost(results, rows),
    sourceOnly: sourceOnlyCases,
    limits: [
      'Archives are those of short runs; the 256 MiB archive bound itself is not reached here',
      'Live-history CPU is the whole agent container, next to an equal read-free window',
      'The stopped checkpoint read inside agent recovery is not timed separately',
      'Kill points are between checkpoint writes; torn writes are reproduced by an outside edit',
    ],
  };
}
