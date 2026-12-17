import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { expectAdmitted, expectChecked, GUARD_ROW_SEPARATOR, guardRowKey, guardState } from '../../../src/adapters/outbound/sqlite/guard-state/index.js';
import { safeCode } from '../../../src/adapters/outbound/sqlite/safe-code.js';
import { expectTriggerRefusal } from '../corrupt-row-fixture.js';

function caught(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  throw Error('expected a refusal');
}

describe('GuardState (SQLite implementation)', () => {
  it('raises, steps and clears one flag per guard and connection', () => {
    const a = new DatabaseSync(':memory:');
    const b = new DatabaseSync(':memory:');
    const guards = guardState(a);
    expect(guards.flag('retention')).toBeNull();
    guards.raise('retention', 'reserve:epoch');
    guards.raise('settlement', 'insert');
    guards.step('retention', 'reserve:snapshot');
    expect(guardState(a).flag('retention')).toBe('reserve:snapshot');
    expect(guardState(a).flag('settlement')).toBe('insert');
    expect(guardState(b).flag('retention')).toBeNull();
    guards.clear('retention');
    guards.clear('retention');
    expect(guards.flag('retention')).toBeNull();
    expect(guards.flag('settlement')).toBe('insert');
  });

  it('refuses nesting, stepping a clear guard and flags a Postgres setting could not carry', () => {
    const guards = guardState(new DatabaseSync(':memory:'));
    expect(() => guards.step('cleanup_ack', 'insert')).toThrow('not open');
    guards.raise('cleanup_ack', 'insert');
    expect(() => guards.raise('cleanup_ack', 'insert')).toThrow('already open');
    for (const flag of ['', 'Insert', "insert';--", 'purge:', `a${'b'.repeat(64)}`])
      expect(() => guards.step('cleanup_ack', flag)).toThrow('Invalid guard flag');
    expect(guards.flag('cleanup_ack')).toBe('insert');
  });

  it('keys the open frame to its row: kept across steps unless replaced, cleared with the flag', () => {
    const guards = guardState(new DatabaseSync(':memory:'));
    guards.raise('settlement', 'insert', ['run-1', 'attempt-1', 'deletion-1']);
    expect(guards.row('settlement')).toBe(['run-1', 'attempt-1', 'deletion-1'].join(GUARD_ROW_SEPARATOR));
    guards.step('settlement', 'purge');
    expect(guards.row('settlement')).toBe(guardRowKey(['run-1', 'attempt-1', 'deletion-1']));
    guards.step('settlement', 'purge', ['row-9']);
    expect(guards.row('settlement')).toBe('row-9');
    guards.clear('settlement');
    expect(guards.row('settlement')).toBeNull();
    guards.raise('retention', 'clock');
    expect(guards.row('retention')).toBeNull();
  });

  it('refuses row keys a trigger could misread', () => {
    for (const parts of [[], [''], ['a b'], ["x';--"], [`a${GUARD_ROW_SEPARATOR}b`], ['x'.repeat(129)], Array(9).fill('a')])
      expect(() => guardRowKey(parts), JSON.stringify(parts)).toThrow('Invalid guard row');
    const guards = guardState(new DatabaseSync(':memory:'));
    expect(() => guards.raise('cleanup_ack', 'insert', ['bad key'])).toThrow('Invalid guard row');
    expect(guards.flag('cleanup_ack')).toBeNull();
  });
});

describe('pre-write refusals match what SQLite raises', () => {
  it('a refused value check is indistinguishable from the trigger RAISE(ABORT)', () => {
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE t(a);CREATE TRIGGER g BEFORE INSERT ON t BEGIN SELECT RAISE(ABORT,'synthetic refusal');END");
    const native = caught(() => db.exec('INSERT INTO t VALUES(1)'));
    const app = caught(() => expectAdmitted(false, 'synthetic refusal'));
    expect({ ...(app as object), message: (app as Error).message }).toEqual({
      ...(native as object),
      message: (native as Error).message,
    });
    expectTriggerRefusal(() => expectAdmitted(0, 'synthetic refusal'), 'synthetic refusal');
    expect(() => expectAdmitted(true, 'x')).not.toThrow();
    expect(() => expectAdmitted(1, 'x')).not.toThrow();
  });

  it('a refused CHECK value is indistinguishable from the CHECK constraint', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE t(a,b,CHECK(a IS b))');
    const native = caught(() => db.exec('INSERT INTO t VALUES(1,2)'));
    const app = caught(() => expectChecked(false, 'a IS b'));
    expect({ ...(app as object), message: (app as Error).message }).toEqual({
      ...(native as object),
      message: (native as Error).message,
    });
    expect(safeCode(app)).toBe('conflict');
  });
});
