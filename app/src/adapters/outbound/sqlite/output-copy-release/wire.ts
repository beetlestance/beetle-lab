import { encodeCanonicalJson, encodeJson, validate } from '@beetle/contracts';
import { captureOutputRetirementRequest, OUTPUT_RETIREMENT_REQUEST_BYTES } from '@beetle/contracts/output-retirement';
import type {
  OutputCopyRelease,
  OutputCopyReleaseKey,
  OutputCopyReleasePage,
  OutputDeletionOperation,
  OutputDeletionValue,
} from '../../../../ports/output-deletion-metadata.js';
import { copyReleaseId } from '../../../../domain/copy-release/index.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { sha256 } from '../input-values.js';
import { closed, natural, scope, uuid } from '../output-deletion/values.js';
export const copyReleaseKinds = [
  'scanOutputCopyReleases',
  'getOutputCopyReleaseRequest',
  'recordOutputCopyRelease',
] as const;
export type CopyReleaseOperation = Extract<OutputDeletionOperation, { kind: (typeof copyReleaseKinds)[number] }>;
export const copyReleaseProperty = {
  scanOutputCopyReleases: 'query',
  getOutputCopyReleaseRequest: 'key',
  recordOutputCopyRelease: 'request',
} as const;
export function isCopyRelease(operation: OutputDeletionOperation): operation is CopyReleaseOperation {
  return (copyReleaseKinds as readonly string[]).includes(operation.kind);
}
function key(value: unknown): OutputCopyReleaseKey {
  closed(value, ['scope', 'runId', 'attemptId']);
  return { scope: scope(value.scope), runId: uuid(value.runId), attemptId: uuid(value.attemptId) };
}
/** Closed request values; the metadata worker rereads every fact before it writes. */
export function captureCopyReleaseOperation(copy: CopyReleaseOperation): CopyReleaseOperation {
  if (copy.kind === 'getOutputCopyReleaseRequest') return { kind: copy.kind, key: key(copy.key) };
  if (copy.kind === 'scanOutputCopyReleases') {
    const query: unknown = copy.query;
    requireRule(query !== null && typeof query === 'object');
    closed(query, Object.hasOwn(query, 'after') ? ['limit', 'after'] : ['limit']);
    natural(query.limit, 32, 1);
    return {
      kind: copy.kind,
      query: { limit: query.limit, ...(query.after === undefined ? {} : { after: uuid(query.after) }) },
    };
  }
  const request: unknown = copy.request;
  closed(request, ['key', 'reply']);
  encodeJson(request.reply, 4096);
  const reply = validate('OutputRetirementReply', request.reply);
  requireRule(reply.ok);
  return { kind: copy.kind, request: { key: key(request.key), reply: reply.value } };
}
export function copyReleaseReplyLimit(operation: CopyReleaseOperation): number {
  if (operation.kind === 'getOutputCopyReleaseRequest') return OUTPUT_RETIREMENT_REQUEST_BYTES;
  return operation.kind === 'scanOutputCopyReleases' ? 16384 : 1024;
}
function sameKey(actual: unknown, expected: OutputCopyReleaseKey): OutputCopyReleaseKey {
  const value = key(actual);
  requireRule(encodeCanonicalJson(value, 1024) === encodeCanonicalJson(expected, 1024));
  return value;
}
function page(operation: Extract<CopyReleaseOperation, { kind: 'scanOutputCopyReleases' }>, input: unknown) {
  closed(input, ['items', 'after']);
  requireRule(Array.isArray(input.items) && input.items.length <= operation.query.limit);
  const items = (input.items as unknown[]).map(key);
  const ids = items.map((item) => item.attemptId);
  requireRule(ids.every((id, index) => index === 0 || ids[index - 1]! < id));
  requireRule(operation.query.after === undefined || ids.every((id) => id > operation.query.after!));
  const after = input.after === null ? null : uuid(input.after);
  requireRule(after === null ? items.length < operation.query.limit : after === ids.at(-1));
  return { items, after } satisfies OutputCopyReleasePage;
}
/** Every reply is bound to its request: key, release ID and order. */
export function copyReleaseReply(operation: CopyReleaseOperation, input: unknown): OutputDeletionValue {
  if (operation.kind === 'scanOutputCopyReleases') return page(operation, input);
  if (operation.kind === 'getOutputCopyReleaseRequest') {
    const value = captureOutputRetirementRequest(input);
    const k = operation.key;
    requireRule(
      value.runId === k.runId &&
        value.attemptId === k.attemptId &&
        value.organizationId === k.scope.organizationId &&
        value.workspaceId === k.scope.workspaceId &&
        value.deletionId === copyReleaseId(k.attemptId, sha256),
    );
    return value;
  }
  closed(input, ['key', 'releaseId', 'state']);
  const k = sameKey(input.key, operation.request.key);
  requireRule(input.state === 'cleaned' && input.releaseId === copyReleaseId(k.attemptId, sha256));
  return { key: k, releaseId: input.releaseId, state: 'cleaned' } satisfies OutputCopyRelease;
}
