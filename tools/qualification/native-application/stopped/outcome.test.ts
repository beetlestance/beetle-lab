import { expect, it } from 'vitest';
import { stoppedCases } from './cases.js';
import { acceptCase, slotWindows } from './expect.js';
import { acceptCustody } from './custody.js';
import { publicStoppedOutcome } from './outcome.js';
import { publicStoppedFailure } from './failure.js';

const revision = 'a'.repeat(40);
const canary = 'PRIVATE-CREDENTIAL-DO-NOT-PUBLISH';
const live = (windows: number) => ({
  status: 200,
  durationMs: 900,
  bytes: 60000,
  windows,
  archiveBytes: 43000,
  readCpuNanos: 250000000,
  quietCpuNanos: 180000000,
  quietMs: 1005,
  path: canary,
});

function caseRow(index: number) {
  const c = stoppedCases[index]!;
  const absent = c.history === 'absent';
  const windows = c.history === 'older' ? 1 : 7;
  return {
    id: c.id,
    step: 'read',
    attemptId: canary,
    engineExitCode: 137,
    slotsBeforeStop: [7, 1],
    slotsAtStop: [7, 1],
    slotsAfterFault: c.fault === 'unlink-slots' ? [] : c.fault === 'tear-newest' ? [1] : [7, 1],
    ...(c.down ? { restartMs: 1300 } : {}),
    ...(index === 0 ? { liveReads: [7, 9, 11, 13, 14].map(live) } : {}),
    ...(c.fault === 'journal-abort'
      ? {
          faultWindow: {
            windowMs: 20000,
            finalised: false,
            unrefundedBytes: 8519680,
            abortLines: 3,
            closures: 0,
            observations: 0,
          },
        }
      : {}),
    run: { state: 'errored', outcome: 'inconclusive', reason: 'artifact_incomplete' },
    retainedLogicalBytes: 185000,
    finalisedMs: 4000,
    history: absent
      ? {
          status: 404,
          code: 'not_found',
          bytes: 132,
          windows: null,
          samples: null,
          sampled: null,
          archiveBytes: null,
          stable: true,
        }
      : {
          status: 200,
          code: null,
          bytes: 48000,
          windows,
          samples: windows,
          sampled: false,
          archiveBytes: 34000,
          stable: true,
        },
  };
}

function custodyRow(index: number) {
  const c = stoppedCases[index]!;
  const rows = c.history === 'absent' ? [] : [48000];
  return {
    id: c.id,
    receipts: 1,
    closures: 1,
    agentHistoryBytes: rows,
    agentChargedBytes: rows.map((bytes) => bytes + 256),
    backendHistoryBytes: rows,
    ...(index === 0
      ? { receipts: 0, closures: 0, agentHistoryBytes: [], agentChargedBytes: [], backendHistoryBytes: [] }
      : {}),
  };
}

function fixture() {
  return {
    format: 'beetle-stopped-runs',
    version: 1,
    status: 'passed',
    phase: 'custody',
    cleanupVerified: true,
    elapsedMs: 600000,
    sourceRevision: revision,
    architecture: 'arm64',
    harnessNode: 'v24.22.3',
    environment: {
      cpus: 4,
      memoryBytes: 16106127360,
      dockerVersion: '28.0.4',
      kernelVersion: '6.8.0',
      cgroupVersion: '2',
    },
    imageIds: Object.fromEntries(
      ['frontend', 'backend', 'agent', 'installer', 'engine', 'offline'].map((role) => [
        role,
        'sha256:' + 'b'.repeat(64),
      ]),
    ),
    private: canary,
    results: {
      cases: stoppedCases.map((_, index) => caseRow(index)),
      custody: stoppedCases.map((_, index) => custodyRow(index)),
      reaped: [{ reapedMs: 61000, remaining: 0 }],
      deletion: {
        id: 'engine-stop',
        state: 'completed',
        step: 'withdrawn',
        refundedLogicalBytes: 185000,
        history: { status: 404, code: 'not_found' },
      },
    },
  };
}

it('projects closed facts and bounds without identifiers, paths or credentials', () => {
  const result = publicStoppedOutcome(fixture(), revision);
  expect(result.status).toBe('passed');
  expect(result.cases.map((row) => row.history.status)).toEqual([200, 200, 200, 404, 404, 404, 404, 200, 200]);
  expect(result.cost.historyBytesPerAttempt).toEqual({ maximum: 48000, limit: 2097152 });
  expect(result.cost.archiveBytesAtStop.limit).toBe(268435456);
  expect(result.cost.liveHistoryRead.limitMs).toBe(30000);
  expect(result.cost.liveHistoryRead.reads[0]!.attributedCpuNanos).toBe(
    250000000 - Math.round((180000000 * 900) / 1005),
  );
  expect(JSON.stringify(result)).not.toContain(canary);
});

it('cannot promote failure, another runtime or source, or failed cleanup', () => {
  for (const patch of [
    { status: 'failed' },
    { cleanupVerified: false },
    { harnessNode: 'v26.7.0' },
    { sourceRevision: 'c'.repeat(40) },
    { phase: 'deletion' },
  ])
    expect(() => publicStoppedOutcome({ ...fixture(), ...patch }, revision)).toThrow();
});

it('refuses history adopted from a faulted checkpoint or from the wrong slot', () => {
  const foreign = fixture();
  foreign.results.cases[6]!.history = caseRow(0).history;
  expect(() => publicStoppedOutcome(foreign, revision)).toThrow();
  const torn = fixture();
  torn.results.cases[7]!.history = caseRow(0).history;
  expect(() => publicStoppedOutcome(torn, revision)).toThrow();
  const unstable = fixture();
  unstable.results.cases[1]!.history.stable = false;
  expect(() => publicStoppedOutcome(unstable, revision)).toThrow();
});

it('refuses bounds beyond the code limits and a commit during the failing write', () => {
  const big = fixture();
  big.results.cases[0]!.history.bytes = 2097153;
  expect(() => publicStoppedOutcome(big, revision)).toThrow();
  const slow = fixture();
  slow.results.cases[0]!.liveReads![0]!.durationMs = 30001;
  expect(() => publicStoppedOutcome(slow, revision)).toThrow();
  const committed = fixture();
  committed.results.cases[8]!.faultWindow!.closures = 1;
  expect(() => publicStoppedOutcome(committed, revision)).toThrow();
  const refunded = fixture();
  refunded.results.cases[8]!.faultWindow!.unrefundedBytes = 1000;
  expect(() => publicStoppedOutcome(refunded, revision)).toThrow();
  const short = fixture();
  short.results.cases[1]!.finalisedMs = 25000;
  expect(() => publicStoppedOutcome(short, revision)).toThrow();
});

it('requires exactly-once custody on both sides', () => {
  const fact = {
    id: 'agent-restart',
    receipts: 1,
    closures: 1,
    agentHistoryBytes: [10],
    agentChargedBytes: [266],
    backendHistoryBytes: [10],
  };
  expect(() => acceptCustody(fact, true, false, 10)).not.toThrow();
  expect(() => acceptCustody({ ...fact, receipts: 2 }, true, false, 10)).toThrow();
  expect(() => acceptCustody({ ...fact, backendHistoryBytes: [] }, true, false, 10)).toThrow();
  expect(() => acceptCustody({ ...fact, agentChargedBytes: [10] }, true, false, 10)).toThrow();
  expect(() => acceptCustody(fact, true, false, 11)).toThrow();
  expect(() => acceptCustody(fact, false, false, null)).toThrow();
  const withdrawn = {
    ...fact,
    receipts: 0,
    closures: 0,
    agentHistoryBytes: [],
    agentChargedBytes: [],
    backendHistoryBytes: [],
  };
  expect(() => acceptCustody(withdrawn, true, true, null)).not.toThrow();
  expect(() => acceptCustody(fact, true, true, 10)).toThrow();
});

it('accepts a case only with two committed slots and a killed engine', () => {
  expect(() => acceptCase(stoppedCases[0]!, { ...caseRow(0), slotsAtStop: [7] })).toThrow();
  expect(() => acceptCase(stoppedCases[0]!, { ...caseRow(0), engineExitCode: 0 })).toThrow();
  expect(() =>
    acceptCase(stoppedCases[0]!, { ...caseRow(0), run: { state: 'finished', outcome: 'passed' } }),
  ).toThrow();
  expect(slotWindows({ slots: [{ valid: true, windows: 1 }, { valid: false }] })).toEqual([1]);
});

it('reports failures with fixed members only and never as passed', () => {
  const raw = fixture();
  raw.status = 'failed';
  raw.phase = canary;
  const result = publicStoppedFailure(
    { ...raw, results: { ...raw.results, failure: { code: canary, site: { file: canary } } } },
    revision,
  );
  expect(result.status).toBe('failed');
  expect(result.phase).toBeNull();
  expect(result.diagnosis).toEqual({ code: 'internal', publicStatus: null, site: null });
  expect(JSON.stringify(result)).not.toContain(canary);
});
