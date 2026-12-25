import {
  captureLiveMetricHistory,
  liveMetricScopeMatches,
  validateApi,
  runArtifactPageMatches,
  captureRunArtifactCursor,
} from '@beetle/contracts/api';
import type { RunArtifactPage, RunStoppedHistory } from '@beetle/contracts/api';
import { RECORDINGS } from '@beetle/contracts/recordings';
import type { OutputFileRecord } from '../../../../ports/output-bytes.js';
import { captureEventBinding } from '../../../../domain/events/index.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { decodeArtifact } from '../output-custody/index.js';
import { boundedCopy, lower, sha256 } from '../input-values.js';
import type {
  PublishedArtifactRead,
  RunArtifactKey,
  RunArtifactListQuery,
  RunAttemptReadKey,
  SnapshotSource,
} from '../../../../ports/run-artifacts.js';
import type { EventBinding } from '../../../../ports/events.js';
import type { Operation } from '../protocol.js';
export type ArtifactReadOperation = Extract<
  Operation,
  { kind: 'listRunArtifacts' | 'getRunArtifact' | 'getRunStoppedHistory' }
>;
export function artifactReadOperation(input: unknown): input is ArtifactReadOperation {
  const kind =
    input && typeof input === 'object' ? (Object.getOwnPropertyDescriptor(input, 'kind')?.value as unknown) : undefined;
  return kind === 'listRunArtifacts' || kind === 'getRunArtifact' || kind === 'getRunStoppedHistory';
}
export const FILTERED_ARTIFACTS = 8;
export function captureArtifactReadOperation(input: unknown): ArtifactReadOperation {
  const copy = boundedCopy(input, 4096) as ArtifactReadOperation & { messageId?: number };
  requireRule(artifactReadOperation(copy));
  const list = copy.kind === 'listRunArtifacts';
  const key = list ? copy.query : copy.key;
  captureHeader(copy);
  const keys = list ? ['scope', 'id', 'attemptId', 'limit', 'cursor', 'kinds'] : ['scope', 'id', 'attemptId'];
  if (copy.kind === 'getRunArtifact') keys.push('artifactId');
  requireRule(key !== null && typeof key === 'object' && Object.keys(key).every((k) => keys.includes(k)));
  requireRule(
    validateApi('WorkspaceScope', key.scope).ok &&
      validateApi('Uuid', key.id).ok &&
      validateApi('Uuid', key.attemptId).ok,
  );
  const base = {
    id: lower(key.id),
    attemptId: lower(key.attemptId),
    scope: {
      kind: 'workspace' as const,
      organizationId: lower(key.scope.organizationId),
      workspaceId: lower(key.scope.workspaceId),
    },
  };
  if (copy.kind === 'getRunArtifact') {
    requireRule(validateApi('Uuid', copy.key.artifactId).ok);
    return { kind: copy.kind, key: { ...base, artifactId: lower(copy.key.artifactId) } };
  }
  if (copy.kind === 'getRunStoppedHistory') return { kind: copy.kind, key: base };
  return { kind: copy.kind, query: captureList(base, copy.query) };
}
function captureList(base: Omit<RunArtifactListQuery, 'limit'>, query: RunArtifactListQuery): RunArtifactListQuery {
  requireRule(Number.isSafeInteger(query.limit) && query.limit >= 1 && query.limit <= 100);
  if (query.cursor !== undefined) captureRunArtifactCursor(query.cursor);
  if (query.kinds !== undefined) return { ...base, limit: query.limit, kinds: captureKinds(query) };
  return { ...base, limit: query.limit, ...(query.cursor === undefined ? {} : { cursor: query.cursor }) };
}
/** A filtered read is one short page, which is what keeps it out of the large-read lane. */
function captureKinds({ kinds, limit, cursor }: RunArtifactListQuery): string[] {
  requireRule(Array.isArray(kinds) && cursor === undefined && limit <= FILTERED_ARTIFACTS);
  requireRule(
    kinds.length >= 1 && kinds.length <= FILTERED_ARTIFACTS && kinds.every((kind) => typeof kind === 'string'),
  );
  return [...kinds];
}

export function captureArtifactReadReply(
  operation: ArtifactReadOperation,
  input: unknown,
): RunArtifactPage | PublishedArtifactRead | RunStoppedHistory {
  if (operation.kind === 'listRunArtifacts') {
    const checked = validateApi('RunArtifactPage', boundedCopy(input, 73728));
    requireRule(checked.ok);
    requireRule(runArtifactPageMatches(checked.value, operation.query));
    return checked.value;
  }
  if (operation.kind === 'getRunStoppedHistory') {
    return captureStoppedHistory(input, operation.key);
  }
  const value = boundedCopy(input, 4096) as PublishedArtifactRead;
  requireRule(
    value !== null &&
      typeof value === 'object' &&
      Object.keys(value).every((key) => ['record', 'kind', 'snapshot'].includes(key)) &&
      Object.hasOwn(value, 'record') &&
      Object.hasOwn(value, 'kind') &&
      typeof value.kind === 'string' &&
      /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value.kind),
  );
  const reply = { record: captureRecord(operation.key, value.record), kind: value.kind };
  // Every snapshot says who may have it, and no other file does.
  requireRule((value.kind === RECORDINGS.heapSnapshot.kind) === Object.hasOwn(value, 'snapshot'));
  return value.snapshot === undefined ? reply : { ...reply, snapshot: captureSnapshot(value.snapshot) };
}
function captureSnapshot(input: SnapshotSource): SnapshotSource {
  requireRule(input !== null && typeof input === 'object' && Object.keys(input).length === 2);
  const { adminsOnly, environment } = input;
  requireRule(typeof adminsOnly === 'boolean' && (environment === null || typeof environment === 'string'));
  return { adminsOnly, environment };
}
function captureRecord(key: RunArtifactKey, input: unknown): OutputFileRecord {
  const record = boundedCopy(input, 4096) as OutputFileRecord;
  requireRule(record !== null && typeof record === 'object' && Object.keys(record).length === 2);
  const binding = captureEventBinding(record.binding);
  const artifact = decodeArtifact(record.artifact);
  requireBinding(binding, key);
  requireRule(
    artifact.artifactId === key.artifactId &&
      artifact.phase === 'published' &&
      artifact.offset === artifact.bytes &&
      artifact.identity !== null &&
      artifact.writer === null,
  );
  return { binding, artifact };
}

function requireBinding(binding: EventBinding, key: RunArtifactKey): void {
  requireRule(
    binding.key.runId === key.id &&
      binding.key.attempt.attemptId === key.attemptId &&
      binding.key.attempt.organizationId === key.scope.organizationId &&
      binding.key.attempt.workspaceId === key.scope.workspaceId,
  );
}
function captureHeader(copy: ArtifactReadOperation & { messageId?: number }): void {
  const field = copy.kind === 'listRunArtifacts' ? 'query' : 'key';
  requireRule(Object.keys(copy).every((k) => ['kind', field, 'messageId'].includes(k)));
  if (Object.hasOwn(copy, 'messageId')) requireRule(Number.isSafeInteger(copy.messageId) && copy.messageId! > 0);
}

/** A chart state, with the history it carries checked against this exact attempt. */
function captureStoppedHistory(input: unknown, key: RunAttemptReadKey): RunStoppedHistory {
  const checked = validateApi('RunStoppedHistory', boundedCopy(input, 2_097_152 + 1024));
  requireRule(checked.ok);
  const value = checked.value;
  if (value.state !== 'ready') return value;
  const history = captureLiveMetricHistory(value.history, sha256);
  requireRule(liveMetricScopeMatches(history.scope, { ...key.scope, attemptId: key.attemptId, generation: 1 }));
  return { state: 'ready', history };
}
