import type { RetiredReclaimQuery } from '../../../../ports/output-deletion-metadata.js';
import { validateApi } from '@beetle/contracts/api';
import { reclaimPosition } from '../retired-reclaim/cursor.js';
import { encodeJson, validate } from '@beetle/contracts';
import type {
  OutputDeletionOperation,
  OutputDeletionKey,
  OutputDeletionFileKey,
} from '../../../../ports/output-deletion-metadata.js';
import type { OutputDeletionRequest, OutputDeletionReceipt } from '../../../../ports/output-deletion.js';
import { prepareOutputDeletion } from '../../../../application/output-deletion/index.js';
import { captureEventBinding } from '../../../../domain/events/index.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { decodeArtifact } from '../output-custody/index.js';
import { boundedCopy, sha256 } from '../input-values.js';
import { closed, hash, natural, scope, uuid } from './values.js';
import {
  captureCopyReleaseOperation,
  copyReleaseKinds,
  copyReleaseProperty,
  isCopyRelease,
} from '../output-copy-release/wire.js';
import type { CopyReleaseOperation } from '../output-copy-release/wire.js';
const kinds = [
  'beginOutputDeletion',
  'getOutputDeletion',
  'getOutputRetirementRequest',
  'reserveOutputCleanupControl',
  'getOutputCleanupAck',
  'recordOutputCleanupAck',
  'scanOutputSettlements',
  'scanOutputRetirements',
  'getOutputDeletionFile',
  'recordOutputDeletionPlan',
  'recordOutputDeletionAbsence',
  'scanOutputDeletions',
  'reclaimRetiredOutputs',
  ...copyReleaseKinds,
];
export function deletionOperation(value: unknown): value is OutputDeletionOperation {
  const descriptor = value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, 'kind') : undefined;
  return !!descriptor && 'value' in descriptor && kinds.includes(descriptor.value as string);
}
function key(value: unknown, file = false): OutputDeletionKey | OutputDeletionFileKey {
  closed(value, file ? ['scope', 'id', 'runId', 'ordinal'] : ['scope', 'id', 'runId']);
  const base = { scope: scope(value.scope), id: uuid(value.id), runId: uuid(value.runId) };
  if (!file) return base;
  natural(value.ordinal, 127);
  return { ...base, ordinal: value.ordinal };
}
export function nativePlan(value: unknown, absent = false): OutputDeletionRequest | OutputDeletionReceipt {
  closed(value, [
    'record',
    'deletionId',
    'deletionVersion',
    'namespaceIdentity',
    'preparationIdentity',
    ...(absent ? ['phase'] : []),
  ]);
  const deletionId = uuid(value.deletionId);
  requireRule(value.deletionVersion === 1);
  hash(value.namespaceIdentity);
  hash(value.preparationIdentity);
  closed(value.record, ['binding', 'artifact']);
  const record = {
    binding: captureEventBinding(value.record.binding),
    artifact: decodeArtifact(value.record.artifact),
  };
  requireRule(
    record.artifact.phase === 'published' &&
      record.artifact.writer === null &&
      record.artifact.identity !== null &&
      record.artifact.offset === record.artifact.bytes,
  );
  const plan = {
    record,
    deletionId,
    deletionVersion: 1 as const,
    namespaceIdentity: value.namespaceIdentity,
    preparationIdentity: value.preparationIdentity,
  };
  if (!absent) return plan;
  requireRule(value.phase === 'absent');
  return { ...plan, phase: 'absent' };
}
function captureScan(value: unknown) {
  requireRule(value !== null && typeof value === 'object');
  closed(value, Object.hasOwn(value, 'cursor') ? ['limit', 'cursor'] : ['limit']);
  natural(value.limit, 32, 1);
  if (value.cursor !== undefined) requireRule(typeof value.cursor === 'string' && value.cursor.length <= 256);
  return { limit: value.limit, ...(value.cursor === undefined ? {} : { cursor: value.cursor as string }) };
}
function captureReclaim(value: unknown): RetiredReclaimQuery {
  requireRule(value !== null && typeof value === 'object');
  closed(value, Object.hasOwn(value, 'cursor') ? ['limit', 'requestedAt', 'cursor'] : ['limit', 'requestedAt']);
  natural(value.limit, 32, 1);
  requireRule(validateApi('RunTimestamp', value.requestedAt).ok && String(value.requestedAt).length === 24);
  if (value.cursor !== undefined) reclaimPosition(value.cursor as string);
  const owned = { limit: value.limit, requestedAt: value.requestedAt as string };
  return value.cursor === undefined ? owned : { ...owned, cursor: value.cursor as string };
}
function captureWrite(
  kind: 'recordOutputDeletionPlan' | 'recordOutputDeletionAbsence',
  value: unknown,
): OutputDeletionOperation {
  const absent = kind === 'recordOutputDeletionAbsence';
  closed(value, ['key', 'expectedVersion', absent ? 'receipt' : 'plan']);
  natural(value.expectedVersion, 3, 1);
  const owned = { key: key(value.key, true) as OutputDeletionFileKey, expectedVersion: value.expectedVersion };
  return absent
    ? {
        kind: 'recordOutputDeletionAbsence',
        request: { ...owned, receipt: nativePlan(value.receipt, true) as OutputDeletionReceipt },
      }
    : {
        kind: 'recordOutputDeletionPlan',
        request: { ...owned, plan: nativePlan(value.plan) as OutputDeletionRequest },
      };
}
const property: Record<OutputDeletionOperation['kind'], string> = {
  beginOutputDeletion: 'command',
  getOutputDeletion: 'key',
  getOutputRetirementRequest: 'key',
  reserveOutputCleanupControl: 'key',
  getOutputCleanupAck: 'key',
  recordOutputCleanupAck: 'request',
  getOutputDeletionFile: 'key',
  recordOutputDeletionPlan: 'request',
  recordOutputDeletionAbsence: 'request',
  scanOutputDeletions: 'query',
  scanOutputRetirements: 'query',
  scanOutputSettlements: 'query',
  reclaimRetiredOutputs: 'query',
  ...copyReleaseProperty,
};
export function captureDeletionOperation(input: unknown): OutputDeletionOperation {
  const copy = boundedCopy(input, 12288) as OutputDeletionOperation & { messageId?: number };
  requireRule(deletionOperation(copy));
  captureEnvelope(copy);
  if (isScan(copy)) return { kind: copy.kind, query: captureScan(copy.query) };
  if (isCopyRelease(copy)) return captureCopyReleaseOperation(copy);
  return captureKeyed(copy);
}

function captureKeyed(
  copy: Exclude<OutputDeletionOperation, CopyReleaseOperation | ScanOperation>,
): OutputDeletionOperation {
  switch (copy.kind) {
    case 'beginOutputDeletion':
      return { kind: copy.kind, command: prepareOutputDeletion(copy.command, sha256) };
    case 'recordOutputCleanupAck':
      return captureAckWrite(copy.request);
    case 'getOutputCleanupAck':
    case 'reserveOutputCleanupControl':
    case 'getOutputRetirementRequest':
    case 'getOutputDeletion':
      return { kind: copy.kind, key: key(copy.key) };
    case 'getOutputDeletionFile':
      return { kind: copy.kind, key: key(copy.key, true) as OutputDeletionFileKey };
    case 'reclaimRetiredOutputs':
      return { kind: copy.kind, query: captureReclaim(copy.query) };
    default:
      return captureWrite(copy.kind, copy.request);
  }
}

function captureAckWrite(input: unknown): Extract<OutputDeletionOperation, { kind: 'recordOutputCleanupAck' }> {
  closed(input, ['key', 'reply']);
  encodeJson(input.reply, 4096);
  const reply = validate('OutputRetirementReply', input.reply);
  requireRule(reply.ok);
  return { kind: 'recordOutputCleanupAck', request: { key: key(input.key), reply: reply.value } };
}

function captureEnvelope(copy: OutputDeletionOperation & { messageId?: number }): void {
  const hasMessageId = Object.hasOwn(copy, 'messageId');
  closed(copy, ['kind', property[copy.kind], ...(hasMessageId ? ['messageId'] : [])]);
  if (hasMessageId) natural(copy.messageId, Number.MAX_SAFE_INTEGER, 1);
}

type ScanOperation = Extract<
  OutputDeletionOperation,
  { kind: 'scanOutputSettlements' | 'scanOutputRetirements' | 'scanOutputDeletions' }
>;
function isScan(operation: OutputDeletionOperation): operation is ScanOperation {
  return ['scanOutputSettlements', 'scanOutputRetirements', 'scanOutputDeletions'].includes(operation.kind);
}
