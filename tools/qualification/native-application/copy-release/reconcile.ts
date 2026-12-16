/**
 * The upgrade pass's rollback swaps in a copy of the sealed backup, so task folders prepared
 * before it carry new device and inode numbers and cleanup refuses them (decision 030). The
 * operator then runs the offline `agent reconcile --apply` (guides/reconcile-task-folders);
 * this does the same with the serving agent stopped and removed, then recreates it.
 */
import assert from 'node:assert/strict';
import type { Fixture } from '../compose/fixture.js';

export interface ReconcileOutcome {
  readonly attemptId: string;
  readonly outcome: string;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The per-attempt lines and the summary of `reconcile --apply`; anything else fails. */
export function reconcileOutcomes(output: string): ReconcileOutcome[] {
  const rows = output
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const summary = rows.at(-1);
  assert(summary?.mode === 'apply' && summary.stopped === false && summary.refused === 0, 'reconcile did not finish');
  const outcomes = rows.slice(0, -1).map((row) => {
    assert(typeof row.attemptId === 'string' && uuid.test(row.attemptId) && typeof row.outcome === 'string');
    return { attemptId: row.attemptId, outcome: row.outcome };
  });
  assert.equal(outcomes.length, summary.attempts);
  return outcomes;
}

/** The restored Run's folder is reconciled; a Run prepared after the rollback needs nothing. */
export function acceptReconciled(outcomes: readonly ReconcileOutcome[], restored: string): void {
  const row = outcomes.find((item) => item.attemptId === restored);
  assert.equal(row?.outcome, 'reconciled', `${restored}: restored task folder not reconciled`);
  assert(outcomes.every((item) => item.attemptId === restored || item.outcome === 'current'));
}

/** Leaves the backend and agent stopped, as settleReleases expects to find them. */
export function reconcileRestored(f: Fixture): ReconcileOutcome[] {
  f.compose('stop', 'backend', 'agent');
  f.compose('rm', '-f', 'agent');
  const output = f.composeWithin(
    300_000,
    'run',
    '--rm',
    '--no-deps',
    '--name',
    f.agent,
    'agent',
    'reconcile',
    '--apply',
  );
  f.compose('up', '--no-start', '--no-build', 'agent');
  return reconcileOutcomes(output);
}
