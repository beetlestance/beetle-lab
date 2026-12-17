/**
 * Stopped-run cases on the packaged stack. Each case is one real k6 run whose engine container is
 * killed after two checkpoint writes. `down` names the control service stopped before that kill and
 * restarted after the fault; `fault` is applied from outside the containers, at the seams the source
 * fault tests use (`*stopped*faults*`). `history` is the only accepted stopped-history outcome.
 */
export type StoppedService = 'agent' | 'backend';
export type FileFault = 'unlink-slots' | 'truncate-data' | 'corrupt-index' | 'foreign-slots' | 'tear-newest';
export type StoppedFault = FileFault | 'journal-abort';
/** newest/older: history of exactly that checkpoint slot as it was at the kill; absent: none. */
export type HistoryExpectation = 'newest' | 'older' | 'absent';
export interface StoppedCase {
  readonly id: string;
  readonly contractCase: string;
  readonly down: StoppedService | null;
  readonly fault: StoppedFault | null;
  readonly history: HistoryExpectation;
}

export const stoppedCases: readonly StoppedCase[] = Object.freeze([
  { id: 'engine-stop', contractCase: 'baseline', down: null, fault: null, history: 'newest' },
  { id: 'agent-restart', contractCase: 'restart-before-receipt', down: 'agent', fault: null, history: 'newest' },
  { id: 'backend-restart', contractCase: 'restart-before-receipt', down: 'backend', fault: null, history: 'newest' },
  {
    id: 'missing-checkpoints',
    contractCase: 'corrupt-or-missing-tail',
    down: 'agent',
    fault: 'unlink-slots',
    history: 'absent',
  },
  {
    id: 'truncated-archive',
    contractCase: 'corrupt-or-missing-tail',
    down: 'agent',
    fault: 'truncate-data',
    history: 'absent',
  },
  {
    id: 'corrupt-index',
    contractCase: 'corrupt-or-missing-tail',
    down: 'agent',
    fault: 'corrupt-index',
    history: 'absent',
  },
  { id: 'foreign-scope', contractCase: 'mismatched-scope', down: 'agent', fault: 'foreign-slots', history: 'absent' },
  {
    id: 'torn-checkpoint',
    contractCase: 'stop-during-checkpoint-write',
    down: 'agent',
    fault: 'tear-newest',
    history: 'older',
  },
  {
    id: 'history-write-failure',
    contractCase: 'stop-during-checkpoint-write',
    down: 'agent',
    fault: 'journal-abort',
    history: 'newest',
  },
] as const);

export const stoppedCaseIds = stoppedCases.map((item) => item.id);

/**
 * Cases that stay source-only, with the reason they cannot be injected from outside the packaged images
 * and the in-process test that covers them instead.
 */
export const sourceOnlyCases = Object.freeze([
  {
    contractCase: 'deletion-during-read',
    seam: 'archive, slot or root unlinked after the agent opens its descriptor',
    reason:
      'the read holds its descriptors for milliseconds inside the agent; the in-process stoppedHistoryPorts hook forces the interleaving',
    test: 'agent/test/installation/stopped-history-open-read.test.ts',
  },
  {
    contractCase: 'deletion-during-read',
    seam: 'run deletion while the backend waits for the history fetch',
    reason:
      'the pending-history window inside one backend finalisation cannot be held open from outside; the packaged case deletes after the receipt',
    test: 'app/test/output-runtime/history-deletion.test.ts',
  },
  {
    contractCase: 'stop-during-checkpoint-write',
    seam: 'slot rewritten while the agent is reading it',
    reason: 'needs the same in-process open hook as above',
    test: 'agent/test/installation/stopped-history-open-read.test.ts',
  },
] as const);

/** Code bounds (docs/system/contracts/active-history.md); never loosened here. */
export const stoppedBounds = Object.freeze({
  historyBytes: 2097152,
  archiveBytes: 268435456,
  readMs: 30000,
  /** On the one-CPU agent a read that used more CPU than its 30 s deadline could not have finished. */
  readCpuNanos: 30_000_000_000,
});

/** Agent journal rows charge the history plus a fixed 256-byte row allowance. */
export const STOPPED_HISTORY_ROW_ALLOWANCE = 256;
