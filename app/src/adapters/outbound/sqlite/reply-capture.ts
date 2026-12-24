/**
 * The one capture a metadata reply passes through. The worker runs it before it posts and the main thread runs it
 * again on what it receives. A reply over its bounds is refused by the worker as that request's own failure, so a
 * reply that fails on the main thread can only be a broken one.
 */
import { encodeJson } from '@beetle/contracts';
import { checkedRunPinReceipt } from '../../../application/runs/index.js';
import { captureSettlementValue, settlementOperation } from './backend-settlement/index.js';
import { captureDeletionReply, deletionOperation } from './output-deletion/index.js';
import { captureDispatchReply, dispatchOperation } from './dispatch-wire.js';
import { captureEventReply, eventOperation } from './event-custody/index.js';
import { captureExecutionReply, executionOperation } from './execution-binding/index.js';
import { captureExportReply, exportOperation } from './export-wire.js';
import { captureHistoryReply, historyOperation } from './run-history/index.js';
import { boundedCopy, operationReplyLimit } from './input.js';
import { captureLocalSessionReply, localSessionOperation } from './local-session/index.js';
import { captureNamespaceDeletionReply } from './namespace-deletion/index.js';
import { absenceOperation, captureAbsenceReply } from './output-absence/index.js';
import { captureOutputReply, outputOperation } from './output-custody/index.js';
import { captureFinalizationReply, finalizationOperation } from './output-finalization/index.js';
import { captureResultReply, resultOperation } from './run-results/index.js';
import { captureRetentionReply, retentionOperation } from './retention-wire/index.js';
import { artifactReadOperation, captureArtifactReadReply } from './run-artifacts/index.js';
import { captureCancelRunReply } from './run-cancellation-reply.js';
import { captureRunEventsReply, runEventsOperation } from './run-events/index.js';
import { StorageError } from './protocol.js';
import { operationCode } from './safe-code.js';
import type { Operation, Value } from './protocol.js';

export function captureReply(operation: Operation, original: unknown): Value {
  try {
    return controlReply(operation, original) ?? custodyReply(operation, original);
  } catch (error) {
    // Looked at only after a failure, so a reply that fits is encoded once, as before.
    const refusal = fits(original, operationReplyLimit(operation)) ? error : new StorageError('answer_too_large');
    reportRefusedReply(operation.kind, operationCode(refusal), original);
    throw refusal;
  }
}
/** The server's trace of a reply it refused: fixed names and a size, never content. */
function reportRefusedReply(kind: Operation['kind'], code: string, reply: unknown): void {
  const line = { component: 'metadata', event: 'reply_refused', kind, code, bytes: replyBytes(reply) };
  process.stderr.write(`${JSON.stringify(line)}\n`);
}
/** Its size as JSON; null when it cannot be written as JSON at all. */
function replyBytes(reply: unknown): number | null {
  try {
    return Buffer.byteLength(JSON.stringify(reply) ?? '');
  } catch {
    return null;
  }
}
function fits(value: unknown, limit: number): boolean {
  try {
    encodeJson(value, limit);
    return true;
  } catch {
    return false;
  }
}
/** Retention, settlement, export, session, deletion and history owners. Undefined: not one of these. */
function controlReply(operation: Operation, value: unknown): Value | undefined {
  if (operation.kind === 'deleteNamespace') return captureNamespaceDeletionReply(operation.command, value);
  if (historyOperation(operation)) return captureHistoryReply(operation, value);
  if (retentionOperation(operation)) return captureRetentionReply(operation, value);
  if (settlementOperation(operation)) return captureSettlementValue(operation, value);
  if (exportOperation(operation)) return captureExportReply(operation, value);
  if (localSessionOperation(operation)) return captureLocalSessionReply(operation, value) as Value;
  if (deletionOperation(operation)) return captureDeletionReply(operation, value);
  return runReadReply(operation, value);
}
function runReadReply(operation: Operation, value: unknown): Value | undefined {
  if (executionOperation(operation)) return captureExecutionReply(operation.key, value);
  if (artifactReadOperation(operation)) return captureArtifactReadReply(operation, value);
  if (runEventsOperation(operation)) return captureRunEventsReply(operation.query, value);
  if (resultOperation(operation)) return captureResultReply(operation.key, value);
  return undefined;
}
/** Output and dispatch custody, mutations bound to their command, and every other reply as a bounded copy. */
function custodyReply(operation: Operation, value: unknown): Value {
  if (absenceOperation(operation)) return captureAbsenceReply(operation, value);
  if (finalizationOperation(operation)) return captureFinalizationReply(operation, value);
  if (outputOperation(operation)) return captureOutputReply(operation, value);
  if (eventOperation(operation)) return captureEventReply(operation, value);
  if (dispatchOperation(operation)) return captureDispatchReply(operation, value);
  return boundReply(operation, value);
}
function boundReply(operation: Operation, value: unknown): Value {
  if (operation.kind === 'cancelRun') return captureCancelRunReply(value, operation.command);
  if (operation.kind === 'runPin') return checkedRunPinReceipt(value as Value, operation.command);
  return boundedCopy(value, operationReplyLimit(operation)) as Value;
}
