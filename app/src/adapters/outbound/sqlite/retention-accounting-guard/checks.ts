import type { SqlInputValue } from '../connection.js';
import { expectAdmitted } from '../guard-state/index.js';
import { childWriteAllowed } from '../retention-apply/authorize.js';
import { epochAllowed, tuple, usageAllowed } from './predicates.js';
import type { Insert } from './predicates.js';
import type { ApplyFrame, ClockFrame, CompletionFrame, ExpiryFrame, Prepared, ReservationFrame } from './types.js';

/**
 * Pure comparisons of one write with the live frame. The SQLite trigger callbacks call them with
 * the row the trigger sees; the executors call them through `admitRetention` with the row they are
 * about to write, so either refuses on its own with the trigger's message.
 */
type Row = readonly SqlInputValue[];
type Counters = Prepared['before'];

export function reservationInsertAllowed(f: ReservationFrame, input: Insert): number {
  const s = f.prepared.snapshot;
  if (input.organization !== s.scope.organizationId || input.workspace !== s.scope.workspaceId) return 0;
  if (input.kind === 'epoch') return epochAllowed(f, input);
  return input.kind === 'snapshot' && f.phase === 'snapshot' && input.id === s.id && input.body === f.prepared.body
    ? 1
    : 0;
}
export function storageCounterAllowed(f: ReservationFrame | ExpiryFrame | ClockFrame, before: unknown, after: unknown) {
  return f.phase === 'storage' && before === tuple(f.prepared.before) && after === tuple(f.prepared.after) ? 1 : 0;
}
export interface Removal {
  readonly kind: unknown;
  readonly id: unknown;
  readonly body: unknown;
  readonly binding: unknown;
}
function progressRemovalAllowed(f: ExpiryFrame, input: Removal): number {
  return f.phase === 'progress_delete' &&
    typeof input.binding === 'string' &&
    typeof input.body === 'string' &&
    f.prepared.progress.get(input.binding) === input.body
    ? 1
    : 0;
}
export function removalAllowed(f: ExpiryFrame, input: Removal): number {
  const p = f.prepared;
  if (input.kind === 'progress') return progressRemovalAllowed(f, input);
  return f.phase === 'delete' &&
    input.kind === 'snapshot' &&
    input.id === p.snapshot.id &&
    input.body === p.body &&
    input.binding === p.binding
    ? 1
    : 0;
}
export interface Completion {
  readonly id: unknown;
  readonly body: unknown;
  readonly applied: unknown;
  readonly completedAt: unknown;
}
export function completionAllowed(f: CompletionFrame, input: Completion): number {
  const p = f.prepared;
  return input.id === p.snapshot.id &&
    input.body === p.body &&
    input.applied === p.applyBody &&
    input.completedAt === p.completedAt
    ? 1
    : 0;
}
/** The phase each owner write kind belongs to. */
const writePhase: Readonly<Record<string, ApplyFrame['phase']>> = {
  intent: 'intents',
  file: 'files',
  receipt: 'receipts',
};
/** Whether this is exactly the prepared owner write at `index` of the frame's current phase. */
export function ownerRowAllowed(f: ApplyFrame, kind: unknown, index: number, binding: unknown, body: unknown) {
  if (typeof kind !== 'string' || writePhase[kind] !== f.phase) return false;
  const p = f.prepared;
  if (kind === 'file') {
    const file = p.files[index];
    return !!file && binding === file.binding && body === null;
  }
  const child = p.children[index];
  return !!child && childWriteAllowed(child, kind, binding, body) === 1;
}
export function progressRowAllowed(f: ApplyFrame, index: number, binding: unknown, body: unknown): boolean {
  const p = f.prepared;
  const child = p.children[index];
  if (f.phase !== 'progress' || !child) return false;
  const expected = JSON.stringify([
    p.snapshot.id,
    index,
    child.original.runId,
    child.command.id,
    child.summary.requestId,
  ]);
  return binding === expected && body === child.progress;
}
export function snapshotApplyAllowed(f: ApplyFrame, id: unknown, body: unknown, applied: unknown): boolean {
  const p = f.prepared;
  return f.phase === 'applied' && id === p.snapshot.id && body === p.snapshotBody && applied === p.applyBody;
}

/** As the owner triggers build json_array(NEW...) from the inserted columns and their defaults. */
const ownerBinding = {
  intent: (row: Row) => [JSON.stringify([...row.slice(0, 7), 1, 1, ...row.slice(7), null]), null] as const,
  file: (row: Row) => [JSON.stringify([...row, 1, null, null, 0]), null] as const,
  receipt: (row: Row) => [JSON.stringify(row.slice(0, 3)), row[3]] as const,
};
function counters(value: Counters): number[] {
  return [value.epoch_count, value.snapshot_count, value.charged_bytes, value.clock_ms];
}

/** Pre-write value checks. Each refuses exactly as its SQLite trigger would, before the statement. */
export const admitRetention = {
  epochInsert(f: ReservationFrame, organization: string, workspace: string): void {
    const input = { kind: 'epoch', organization, workspace, id: workspace, body: null };
    expectAdmitted(reservationInsertAllowed(f, input), 'epoch requires paid reservation');
  },
  snapshotInsert(f: ReservationFrame, organization: string, workspace: string, id: string, body: string): void {
    const input = { kind: 'snapshot', organization, workspace, id, body };
    expectAdmitted(reservationInsertAllowed(f, input), 'snapshot requires paid reservation');
  },
  usage(f: ReservationFrame | ExpiryFrame, before: number, after: number): void {
    const allowed = usageAllowed(f, JSON.stringify([1, before]), JSON.stringify([1, after]));
    expectAdmitted(allowed, 'different retention charge');
  },
  storage(f: ReservationFrame | ExpiryFrame | ClockFrame, before: Counters, after: Counters): void {
    const allowed = storageCounterAllowed(
      f,
      JSON.stringify([1, ...counters(before)]),
      JSON.stringify([1, ...counters(after)]),
    );
    expectAdmitted(allowed, 'invalid retention accounting');
  },
  /** Deletes are keyed by the prepared snapshot; the trigger also compares each stored row. */
  progressDelete(f: ExpiryFrame, snapshotId: string): void {
    expectAdmitted(
      f.phase === 'progress_delete' && snapshotId === f.prepared.snapshot.id,
      'retained retention progress',
    );
  },
  snapshotDelete(f: ExpiryFrame, snapshotId: string): void {
    expectAdmitted(f.phase === 'delete' && snapshotId === f.prepared.snapshot.id, 'retained retention snapshot');
  },
  completion(f: CompletionFrame, id: string, completedAt: string): void {
    const p = f.prepared;
    const input = { id, body: p.body, applied: p.applyBody, completedAt };
    expectAdmitted(completionAllowed(f, input), 'immutable retention snapshot');
  },
  owners(f: ApplyFrame, kind: keyof typeof ownerBinding, rows: readonly Row[]): void {
    rows.forEach((row, index) => {
      const [binding, body] = ownerBinding[kind](row);
      expectAdmitted(ownerRowAllowed(f, kind, f.admitted + index, binding, body), 'outside retention reservation');
    });
  },
  progress(f: ApplyFrame, rows: readonly Row[]): void {
    rows.forEach((row, index) => {
      const allowed = progressRowAllowed(f, f.admitted + index, JSON.stringify(row.slice(0, 5)), row[5]);
      expectAdmitted(allowed, 'retention progress requires actual apply');
    });
  },
  snapshotApply(f: ApplyFrame, id: string, applied: string): void {
    const allowed = snapshotApplyAllowed(f, id, f.prepared.snapshotBody, applied);
    expectAdmitted(allowed, 'immutable retention snapshot');
  },
};
