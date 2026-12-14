import { encodeJson } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { Run } from '@beetle/contracts/api';
import { digestMutationIntent } from '../namespaces/index.js';
import type { IntentDigest } from '../namespaces/index.js';
import { immutableSnapshot, requireRule, sameScope, sameUuid } from '../../domain/namespaces/index.js';
import type { RetryRunCommand, RetryRunOperation, RunRetryStore } from '../../ports/runs.js';
import { checkedRun, runSnapshot } from './response.js';

const FIELDS = ['kind', 'id', 'attemptId', 'requestedAt', 'retryOf', 'request', 'intentDigest'];

/** The intent binds the source Run and request; fresh IDs and the clock stay outside it. */
export function prepareRetryRunCommand(operation: RetryRunOperation, digest: IntentDigest): RetryRunCommand {
  const copy = JSON.parse(encodeJson(operation, 65536)) as RetryRunOperation & { intentDigest?: string };
  requireRule(Object.keys(copy).every((key) => FIELDS.includes(key)));
  requireRule(copy.kind === 'retryRun' && validateApi('RetryRunRequest', copy.request).ok);
  const ids = [copy.id, copy.attemptId, copy.retryOf];
  requireRule(ids.every((id) => validateApi('Uuid', id).ok));
  requireRule(new Set(ids.map((id) => id.toLowerCase())).size === ids.length);
  requireRule(validateApi('RunTimestamp', copy.requestedAt).ok);
  const { kind, id, attemptId, requestedAt, retryOf, request } = copy;
  const intentDigest = digestMutationIntent({ kind, retryOf, request }, digest);
  requireRule(copy.intentDigest === undefined || copy.intentDigest === intentDigest);
  const command = { kind, id, attemptId, requestedAt, retryOf, request, intentDigest };
  encodeJson(command, 65536);
  return immutableSnapshot(command);
}

function initialReceipt(value: Run): boolean {
  return (
    value.version === 1 &&
    value.state === 'queued' &&
    value.validationStatus === 'pending' &&
    !value.cancellationRequested &&
    value.reason === null
  );
}

function namesSource(value: Run, retryOf: string): boolean {
  return value.retryOf != null && sameUuid(value.retryOf, retryOf) && !sameUuid(value.id, retryOf);
}

/** A receipt replay returns the first retry's queued Run, never a second new Run. */
export async function retryRun(input: {
  operation: RetryRunOperation;
  digest: IntentDigest;
  store: RunRetryStore;
}): Promise<Run> {
  const expected = prepareRetryRunCommand(input.operation, input.digest);
  const value = checkedRun(await input.store.retry(runSnapshot(expected)));
  requireRule(sameScope(value.scope, expected.request.scope), 'not_found');
  if (!namesSource(value, expected.retryOf) || !initialReceipt(value)) throw new Error('Invalid run retry receipt');
  return value;
}
