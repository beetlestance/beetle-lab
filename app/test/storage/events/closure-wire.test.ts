import { expect, it } from 'vitest';
import { captureEventOperation, captureEventReply } from '../../../src/adapters/outbound/sqlite/event-custody/index.js';
import type { EventOperation } from '../../../src/adapters/outbound/sqlite/event-custody/index.js';
import { ack, eventFixture } from './fixtures.js';

// Decision 055 worker operations: closed carriers, exact binding and a complete or absent discard ACK.
it('captures closure operations with closed carriers and refuses foreign receipts', () => {
  const { binding } = eventFixture();
  expect(captureEventOperation({ kind: 'eventClose', binding })).toEqual({ kind: 'eventClose', binding });
  expect(() => captureEventOperation({ kind: 'eventClose', binding, extra: 1 } as unknown as EventOperation)).toThrow();
  const request = { binding, receipt: ack(binding, 3) };
  expect(captureEventOperation({ kind: 'eventConfirmClosure', request })).toEqual({ kind: 'eventConfirmClosure', request });
  const foreign = { binding, receipt: { ...ack(binding, 3), attemptId: binding.key.runId } };
  expect(() => captureEventOperation({ kind: 'eventConfirmClosure', request: foreign })).toThrow();
  expect(() => captureEventOperation({ kind: 'eventConfirmClosure', request: { binding } } as unknown as EventOperation)).toThrow();
});

it('validates closure replies: binding, reason, prefix order and an ACK that is none or complete', () => {
  const { binding } = eventFixture();
  const operation = { kind: 'eventClose', binding } as const;
  const closure = { reason: 'quota_exhausted', durableThrough: 1, closedThrough: 3, ackConfirmedThrough: 0 };
  expect(captureEventReply(operation, { binding, closure: null })).toEqual({ binding, closure: null });
  expect(captureEventReply(operation, { binding, closure })).toEqual({ binding, closure });
  for (const bad of [{ ...closure, reason: 'other' }, { ...closure, closedThrough: 0 }, { ...closure, ackConfirmedThrough: 2 },
    { ...closure, reason: 'missing_receipt', ackConfirmedThrough: 3 }, { ...closure, extra: 1 }])
    expect(() => captureEventReply(operation, { binding, closure: bad })).toThrow();
  const confirm = { kind: 'eventConfirmClosure', request: { binding, receipt: ack(binding, 3) } } as const;
  expect(() => captureEventReply(confirm, { binding, closure })).toThrow();
  expect(captureEventReply(confirm, { binding, closure: { ...closure, ackConfirmedThrough: 3 } })).toMatchObject({ closure: { ackConfirmedThrough: 3 } });
});
