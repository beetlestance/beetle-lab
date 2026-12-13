/**
 * Pure acceptance of one case's closed facts, used both when the case runs and again by the
 * public projection, so a private outcome cannot be promoted without meeting the same predicate.
 */
import assert from 'node:assert/strict';
import { record } from '../../resources/values.js';
import type { StoppedCase } from './cases.js';
import { stoppedBounds } from './cases.js';

function integer(input: unknown, maximum: number, minimum = 0): number {
  assert(typeof input === 'number' && Number.isSafeInteger(input) && input >= minimum && input <= maximum);
  return input;
}

interface Slot {
  valid: boolean;
  windows?: number;
}
/** Windows of the valid checkpoint slots, newest first. */
export function slotWindows(probe: unknown): number[] {
  const slots = record(probe).slots;
  assert(Array.isArray(slots) && slots.length === 2);
  return (slots as Slot[])
    .filter((slot) => slot.valid)
    .map((slot) => slot.windows!)
    .sort((a, b) => b - a);
}

export function windows(input: unknown, maximum = 2): number[] {
  assert(Array.isArray(input) && input.length <= maximum);
  const rows = input.map((value) => integer(value, 65536, 1));
  for (let index = 1; index < rows.length; index++) assert(rows[index - 1]! > rows[index]!);
  return rows;
}

function expectedWindows(c: StoppedCase, atStop: number[], afterFault: number[]): number | null {
  if (c.history === 'absent') return null;
  if (c.history === 'newest') return atStop[0]!;
  assert.deepEqual(afterFault, [atStop[1]], 'Torn slot must leave exactly the older checkpoint');
  return atStop[1]!;
}

function faultSlots(c: StoppedCase, atStop: number[], afterFault: number[]): void {
  if (c.fault === 'unlink-slots') assert.deepEqual(afterFault, []);
  else if (c.fault !== 'tear-newest') assert.deepEqual(afterFault, atStop);
}

export interface HistoryFacts {
  status: number;
  code: string | null;
  bytes: number;
  windows: number | null;
  samples: number | null;
  sampled: boolean | null;
  archiveBytes: number | null;
  stable: boolean;
}

function history(input: unknown, expected: number | null): HistoryFacts {
  const row = record(input);
  assert.equal(row.stable, true, 'Repeated stopped-history reads differed');
  const bytes = integer(row.bytes, stoppedBounds.historyBytes, 1);
  if (expected === null) {
    assert.equal(row.status, 404, 'Stopped history was retained from a faulted checkpoint');
    assert.equal(row.code, 'not_found');
    return {
      status: 404,
      code: 'not_found',
      bytes,
      windows: null,
      samples: null,
      sampled: null,
      archiveBytes: null,
      stable: true,
    };
  }
  assert.equal(row.status, 200, 'Expected stopped history was not retained');
  assert.equal(row.windows, expected, 'Stopped history did not come from the expected checkpoint');
  assert(typeof row.sampled === 'boolean');
  return {
    status: 200,
    code: null,
    bytes,
    windows: expected,
    samples: integer(row.samples, 900, 1),
    sampled: row.sampled,
    archiveBytes: integer(row.archiveBytes, stoppedBounds.archiveBytes, 1),
    stable: true,
  };
}

/** Throws unless the case's facts meet its single accepted outcome; returns the checked facts. */
export function acceptCase(c: StoppedCase, input: unknown) {
  const row = record(input);
  assert.equal(row.id, c.id);
  assert.equal(row.engineExitCode, 137);
  const atStop = windows(row.slotsAtStop);
  assert.equal(atStop.length, 2, 'Both checkpoint slots must be committed before the stop');
  const afterFault = windows(row.slotsAfterFault);
  faultSlots(c, atStop, afterFault);
  const run = record(row.run);
  assert(['finished', 'errored', 'cancelled'].includes(String(run.state)));
  assert.notEqual(run.outcome, 'passed', 'A killed run cannot pass');
  return {
    id: c.id,
    contractCase: c.contractCase,
    down: c.down,
    fault: c.fault,
    slotsAtStop: atStop,
    history: history(row.history, expectedWindows(c, atStop, afterFault)),
    runState: String(run.state),
    restartMs: c.down ? integer(row.restartMs, 120000, 1) : null,
    finalisedMs: integer(row.finalisedMs, 300000, 1),
  };
}
