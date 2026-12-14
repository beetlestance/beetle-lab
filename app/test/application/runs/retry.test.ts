import { expect, it, vi } from 'vitest';
import type { Run } from '@beetle/contracts/api';
import { prepareRetryRunCommand, retryRun } from '../../../src/application/runs/index.js';
import type { RetryRunCommand, RetryRunOperation } from '../../../src/ports/runs.js';
import { deferred, digest, operation, otherId, runValue } from './fixture.js';

const source = runValue().id;
function retryOperation(id = '00000000-0000-4000-8000-000000000017'): RetryRunOperation {
  const { scope, requestId } = operation().request;
  return { kind: 'retryRun', id, attemptId: '00000000-0000-4000-8000-000000000018',
    requestedAt: '2026-11-10T00:00:00.000Z', retryOf: source, request: { scope, requestId } };
}
function retried(): Run {
  return { ...runValue(), id: '00000000-0000-4000-8000-000000000017', retryOf: source };
}

it('binds the intent to the source Run and request, never to fresh IDs or the clock', () => {
  const first = prepareRetryRunCommand(retryOperation(), digest);
  const later = prepareRetryRunCommand({ ...retryOperation('00000000-0000-4000-8000-000000000027'),
    attemptId: '00000000-0000-4000-8000-000000000028', requestedAt: '2026-11-11T00:00:00.000Z' }, digest);
  expect(later.intentDigest).toBe(first.intentDigest);
  expect(prepareRetryRunCommand({ ...retryOperation(), retryOf: otherId }, digest).intentDigest).not.toBe(first.intentDigest);
  const other = retryOperation(); other.request.requestId = otherId;
  expect(prepareRetryRunCommand(other, digest).intentDigest).not.toBe(first.intentDigest);
  expect(Object.isFrozen(first.request.scope)).toBe(true);
});

it('rejects extra fields, reused identities, malformed time and a forged digest', () => {
  const base = retryOperation();
  const invalid: unknown[] = [
    { ...base, budget: {} }, { ...base, request: { ...base.request, revisionId: otherId } },
    { ...base, id: source }, { ...base, attemptId: base.id }, { ...base, retryOf: 'run-1' },
    { ...base, requestedAt: 'yesterday' }, { ...base, kind: 'createRun' }, { ...base, intentDigest: 'a'.repeat(64) },
  ];
  for (const value of invalid)
    expect(() => prepareRetryRunCommand(value as RetryRunOperation, digest)).toThrow();
});

it('accepts the queued retry the store returns and captures intent across the await', async () => {
  const input = retryOperation(); const held = deferred<Run>(); let sent!: RetryRunCommand;
  const result = retryRun({ operation: input, digest, store: { retry: (command) => { sent = command; return held.promise; } } });
  input.retryOf = otherId; input.request.scope.workspaceId = otherId;
  held.resolve(retried());
  expect(await result).toEqual(retried());
  expect(sent).toMatchObject({ kind: 'retryRun', retryOf: source });
});

it('rejects a reply that is not a new queued Run naming this source, without retry', async () => {
  const run = retried();
  const replies: Run[] = [{ ...run, retryOf: otherId }, { ...run, retryOf: null }, { ...run, id: source },
    { ...run, version: 2 }, { ...run, state: 'active' }, { ...run, validationStatus: 'passed' },
    { ...run, cancellationRequested: true }, { ...run, scope: { ...run.scope, workspaceId: otherId } }];
  for (const reply of replies) {
    const retry = vi.fn(async () => reply);
    await expect(retryRun({ operation: retryOperation(), digest, store: { retry } })).rejects.toThrow();
    expect(retry).toHaveBeenCalledTimes(1);
  }
});
