import { encodeJson } from '@beetle/contracts';
import type { OutputBinding } from '../../../domain/output-owner/index.js';
import { OutputByteError } from '../../../ports/output-bytes.js';
import type { OutputFileRecord } from '../../../ports/output-bytes.js';
import { OUTPUT_DELETION_BYTES } from '../../../ports/output-deletion.js';
import type { OutputDeletionRequest } from '../../../ports/output-deletion.js';
import { captureDeletionIntent, deletionPreparation, fields } from '../files/outputs/index.js';
import type { Claim } from '../files/outputs/index.js';

function invalid(): never {
  throw new OutputByteError('invalid_input');
}
export interface CapturedRange {
  readonly record: OutputFileRecord<OutputBinding>;
  readonly start: number;
  readonly endExclusive: number;
  write(bytes: Uint8Array): Promise<void>;
}
function offset(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}
function range(first: unknown, end: unknown, bytes: number): { start: number; endExclusive: number } {
  const start = offset(first);
  const endExclusive = offset(end);
  if (endExclusive < start || endExclusive > bytes) invalid();
  return { start, endExclusive };
}
/** Same intake as the local read: own data fields only, a published record, a range inside it. */
export function captureRange(input: unknown, claim: Claim): CapturedRange {
  const paced = (input as { paced?: unknown } | null)?.paced === true ? ['paced'] : [];
  const request = fields(input, ['record', 'start', 'endExclusive', 'sink', ...paced]);
  const record = claim(request.record, 'shared');
  const sink = fields(request.sink, ['write']);
  if (typeof sink.write !== 'function') invalid();
  const { start, endExclusive } = range(request.start, request.endExclusive, record.artifact.bytes);
  const artifact = record.artifact;
  if (artifact.phase !== 'published' || artifact.writer !== null || artifact.identity === null) invalid();
  const write = sink.write as (bytes: Uint8Array) => Promise<void>;
  return {
    record,
    start,
    endExclusive,
    write: (bytes) => Reflect.apply(write, request.sink, [bytes]) as Promise<void>,
  };
}
function hash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
/** A persisted removal plan; it must name this store's namespace and its own preparation. */
export function captureRemoval(
  input: unknown,
  claim: (input: unknown) => OutputFileRecord,
  namespaceIdentity: string,
): OutputDeletionRequest {
  const value = fields(input, ['record', 'deletionId', 'deletionVersion', 'namespaceIdentity', 'preparationIdentity']);
  const intent = captureDeletionIntent(
    { record: value.record, deletionId: value.deletionId, deletionVersion: value.deletionVersion },
    claim,
  );
  if (!hash(value.namespaceIdentity) || !hash(value.preparationIdentity)) invalid();
  const result = {
    ...intent,
    namespaceIdentity: value.namespaceIdentity,
    preparationIdentity: value.preparationIdentity,
  };
  encodeJson(result, OUTPUT_DELETION_BYTES);
  if (
    result.namespaceIdentity !== namespaceIdentity ||
    result.preparationIdentity !== deletionPreparation(result, namespaceIdentity)
  )
    throw new OutputByteError('integrity');
  return Object.freeze(result);
}
