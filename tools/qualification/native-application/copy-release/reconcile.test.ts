import { expect, it } from 'vitest';
import { acceptReconciled, reconcileOutcomes } from './reconcile.js';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const summary = (attempts: number, refused = 0) => JSON.stringify({ mode: 'apply', attempts, refused, stopped: false });

it('reads the per-attempt outcomes and the summary of reconcile --apply', () => {
  const output = `Creating\n${JSON.stringify({ attemptId: first, outcome: 'reconciled' })}\n${summary(1)}\n`;
  expect(reconcileOutcomes(output)).toEqual([{ attemptId: first, outcome: 'reconciled' }]);
  acceptReconciled(reconcileOutcomes(output), first);
});

it('fails when a run was refused, the count disagrees or the restored run was not reconciled', () => {
  expect(() => reconcileOutcomes(summary(0, 1))).toThrow('reconcile did not finish');
  expect(() => reconcileOutcomes(summary(1))).toThrow();
  expect(() => acceptReconciled([{ attemptId: first, outcome: 'current' }], first)).toThrow(
    'restored task folder not reconciled',
  );
  expect(() =>
    acceptReconciled(
      [
        { attemptId: first, outcome: 'reconciled' },
        { attemptId: second, outcome: 'reconciled' },
      ],
      first,
    ),
  ).toThrow();
});
