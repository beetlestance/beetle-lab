import type { OutputBinding } from '../domain/output-owner/index.js';
import type { EventBinding } from './events.js';
import type { OutputArtifactState } from './output-custody.js';

export const OUTPUT_CHUNK_BYTES = 65_536;
/** Most bytes one append takes: a bundled transfer records its progress this often. */
export const OUTPUT_APPEND_BYTES = 1_048_576;
export const OUTPUT_FILE_RECORD_BYTES = 4096;
/** A download over this is paced by its client for long: one such read is admitted beside the two jobs. */
export const OUTPUT_PACED_BYTES = 4 * 1_048_576;
export interface OutputFileRecord<B extends OutputBinding = EventBinding> {
  readonly binding: B;
  readonly artifact: OutputArtifactState;
}
export interface OutputFileContext {
  readonly signal?: AbortSignal;
  readonly deadline: number;
  readonly freeSpaceReserveBytes: number;
}
export interface OutputFileReceipt {
  readonly token: string;
  readonly offset: number;
  readonly phase: 'transferring' | 'published';
  readonly identity: string;
}
export interface OutputFileJob<T> {
  /** Positive result includes successful original closes and post-close checks. */
  readonly result: Promise<T>;
  /** Failed original close keeps this pending and retains the native owner. */
  readonly settled: Promise<void>;
}
export interface OutputAppendRequest<B extends OutputBinding = EventBinding> {
  readonly record: OutputFileRecord<B>;
  readonly offset: number;
  readonly bytes: Uint8Array;
}
export interface OutputReadRequest<B extends OutputBinding = EventBinding> {
  readonly record: OutputFileRecord<B>;
  readonly start: number;
  readonly endExclusive: number;
  readonly sink: { write(bytes: Uint8Array): Promise<void> };
  /** The sink goes at a client's speed. One such read takes neither of the two job slots. */
  readonly paced?: true;
}
export type OutputByteErrorCode =
  | 'invalid_input'
  | 'busy'
  | 'closed'
  | 'cancelled'
  | 'deadline'
  | 'custody_missing'
  | 'integrity'
  /** The copied bytes are not what the record declares: discard the staged file and copy it again. */
  | 'damaged'
  | 'io'
  | 'cleanup'
  | 'capacity_unavailable'
  /**
   * An external object store did not answer or refused service (decision 044): nothing was
   * decided, so the caller keeps the work pending and retries. Local files never raise it.
   */
  | 'unavailable';
export class OutputByteError extends Error {
  constructor(readonly code: OutputByteErrorCode) {
    super('Output byte operation failed');
    this.name = 'OutputByteError';
  }
}
/** Sole parent-owned namespace adapter, two jobs and one original per token.
 * Input is captured from the immutable metadata owner; it never resolves paths
 * from an engine-relative filename. No metadata mutation/refund occurs here.
 */
export interface OutputByteStore<B extends OutputBinding = EventBinding> {
  prepare(record: OutputFileRecord<B>, context: OutputFileContext): OutputFileJob<OutputFileReceipt>;
  append(request: OutputAppendRequest<B>, context: OutputFileContext): OutputFileJob<OutputFileReceipt>;
  publish(record: OutputFileRecord<B>, context: OutputFileContext): OutputFileJob<OutputFileReceipt>;
  /** Removes the staged file of a record whose damage is recorded; absent already is success. */
  discard(record: OutputFileRecord<B>, context: OutputFileContext): OutputFileJob<void>;
  read(request: OutputReadRequest<B>, context: OutputFileContext): OutputFileJob<void>;
  /** Fences admission synchronously, drains originals, releases namespace lease last.
   * Cleanup failure is sticky: reject but retain lease and registry ownership.
   */
  close(): Promise<void>;
}
