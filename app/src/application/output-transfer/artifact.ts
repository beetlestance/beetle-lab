import type { OutputBinding } from '../../domain/output-owner/index.js';
import { verifySourceChunk } from '@beetle/contracts/output-source';
import type { SourceChunkRequest } from '@beetle/contracts/output-source';
import type { OutputArtifactKey } from '../../ports/output-artifacts.js';
import type { OutputFileRecord, OutputFileReceipt, OutputFileJob } from '../../ports/output-bytes.js';
import { OUTPUT_CHUNK_BYTES, OutputByteError } from '../../ports/output-bytes.js';
import type { OutputTransferOptions } from '../../ports/output-transfer.js';
import type { TransferOwner } from './ownership.js';
import { client, sourceReply } from './source.js';
import { record, receipt, uuid } from './validation.js';
import { fail, requireTransfer as check } from './errors.js';

export interface ArtifactTransfer {
  options: OutputTransferOptions<OutputBinding>;
  owner: TransferOwner;
  key: OutputArtifactKey<OutputBinding>;
  clock: () => number;
}
function request(transfer: ArtifactTransfer, value: OutputFileRecord<OutputBinding>) {
  check(value.artifact.writer !== null);
  return { key: transfer.key, writerId: value.artifact.writer, expectedVersion: value.artifact.version };
}
function context(transfer: ArtifactTransfer) {
  return transfer.owner.context(transfer.options.freeSpaceReserveBytes, transfer.clock);
}
function newWriter(transfer: ArtifactTransfer): string {
  transfer.owner.check();
  let writerId: string;
  try {
    writerId = transfer.options.newWriterId();
  } catch {
    fail('invalid_input');
  }
  check(uuid(writerId), 'invalid_input');
  return writerId;
}
async function progress(
  transfer: ArtifactTransfer,
  value: OutputFileRecord<OutputBinding>,
  native: OutputFileReceipt,
): Promise<OutputFileRecord<OutputBinding>> {
  const next = record(
    await transfer.owner.call(() =>
      transfer.options.metadata.recordProgress({ ...request(transfer, value), receipt: native }),
    ),
    value,
  );
  check(next.artifact.phase === 'transferring' && next.artifact.writer === value.artifact.writer);
  check(next.artifact.offset === native.offset && next.artifact.identity === native.identity);
  return next;
}
/** One run of a transfer asks its agent for this long, then gives the slot up; progress is kept. */
const SLICE_MS = 60_000;
/** A source that moves less than this in a slice (17 KiB/s) is backed off. */
const SLICE_BYTES = 1_048_576;
export function yieldSlice(transfer: ArtifactTransfer, from: { at: number; offset: number }, offset: number): void {
  if (transfer.clock() - from.at < SLICE_MS) return;
  fail(offset - from.offset < SLICE_BYTES ? 'transport' : 'busy');
}
/** The file store runs two jobs at once; a transfer waits for its turn instead of giving up. */
async function fileJob<T>(transfer: ArtifactTransfer, work: () => OutputFileJob<T>): Promise<T> {
  for (;;) {
    try {
      return await transfer.owner.file(work);
    } catch (error) {
      if (!(error instanceof OutputByteError) || error.code !== 'busy') throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
      transfer.owner.check();
    }
  }
}
/** Appends at the recorded offset and records the offset the file store returns. */
export async function appendBlock(
  transfer: ArtifactTransfer,
  value: OutputFileRecord<OutputBinding>,
  bytes: Uint8Array,
): Promise<OutputFileRecord<OutputBinding>> {
  const offset = value.artifact.offset;
  const policy = context(transfer);
  const native = receipt(
    await fileJob(transfer, () => transfer.options.files.append({ record: value, offset, bytes }, policy)),
    value,
    false,
  );
  check(native.offset === offset + bytes.byteLength);
  return progress(transfer, value, native);
}
async function appendChunks(
  transfer: ArtifactTransfer,
  input: OutputFileRecord<OutputBinding>,
): Promise<OutputFileRecord<OutputBinding>> {
  let value = input;
  const { options, owner, key } = transfer;
  const output = client(options, owner, value.binding);
  const from = { at: transfer.clock(), offset: value.artifact.offset };
  while (value.artifact.offset < value.artifact.bytes) {
    owner.check();
    yieldSlice(transfer, from, value.artifact.offset);
    const offset = value.artifact.offset;
    const selector: SourceChunkRequest = {
      version: 1,
      manifestDigest: key.manifestDigest,
      sourceDigest: key.sourceDigest,
      artifactId: value.artifact.artifactId,
      offset,
      length: Math.min(OUTPUT_CHUNK_BYTES, value.artifact.bytes - offset),
    };
    const response = await owner.call(() =>
      output.sourceChunk(selector, value.artifact.bytes, owner.controller.signal),
    );
    const received = sourceReply(response, value.binding);
    check(received !== null);
    const chunk = verifySourceChunk(received, selector, value.artifact.bytes);
    owner.check();
    const bytes = Uint8Array.from(atob(chunk.base64), (character) => character.charCodeAt(0));
    check(offset + bytes.byteLength === chunk.nextOffset);
    value = await appendBlock(transfer, value, bytes);
  }
  return value;
}
async function publish(
  transfer: ArtifactTransfer,
  value: OutputFileRecord<OutputBinding>,
): Promise<OutputFileRecord<OutputBinding>> {
  const { owner, options } = transfer;
  // The serial producer has left appendChunks permanently before publication.
  const policy = context(transfer);
  const native = receipt(await fileJob(transfer, () => options.files.publish(value, policy)), value, true);
  const next = record(
    await owner.call(() => options.metadata.recordPublication({ ...request(transfer, value), receipt: native })),
    value,
  );
  check(next.artifact.phase === 'published' && next.artifact.writer === null);
  check(next.artifact.offset === native.offset && next.artifact.identity === native.identity);
  return next;
}
/** Takes the logical writer of an unpublished artifact; a recorded writer is this one's to resume. */
async function claim(
  transfer: ArtifactTransfer,
  input: OutputFileRecord<OutputBinding>,
): Promise<OutputFileRecord<OutputBinding>> {
  if (input.artifact.writer !== null) return input;
  const writerId = newWriter(transfer);
  const value = record(
    await transfer.owner.call(() =>
      transfer.options.metadata.claimArtifact({ key: transfer.key, writerId, expectedVersion: input.artifact.version }),
    ),
    input,
  );
  check(value.artifact.writer === writerId && value.artifact.phase === 'transferring');
  return value;
}
/** Claims, verifies or creates the staged file and records its identity before any byte is written. */
export async function stageArtifact(
  transfer: ArtifactTransfer,
  input: OutputFileRecord<OutputBinding>,
): Promise<OutputFileRecord<OutputBinding>> {
  const value = await claim(transfer, input);
  const policy = context(transfer);
  const native = receipt(await fileJob(transfer, () => transfer.options.files.prepare(value, policy)), value, false);
  return progress(transfer, value, native);
}
/** True once every declared byte is staged under a recorded identity. */
function staged(value: OutputFileRecord<OutputBinding>): boolean {
  const { writer, identity, offset, bytes } = value.artifact;
  return writer !== null && identity !== null && offset === bytes;
}
export async function transferArtifact(
  transfer: ArtifactTransfer,
  input: OutputFileRecord<OutputBinding>,
): Promise<void> {
  const { options, owner } = transfer;
  let value = input;
  if (value.artifact.phase === 'published') {
    const policy = context(transfer);
    const native = receipt(await fileJob(transfer, () => options.files.prepare(value, policy)), value, true);
    check(native.identity === value.artifact.identity);
    return;
  }
  if (value.artifact.phase === 'transferring') {
    // A fully staged file needs no second preparation: publication verifies its identity and content.
    if (!staged(value)) value = await stageArtifact(transfer, value);
    if (value.artifact.offset < value.artifact.bytes) value = await appendChunks(transfer, value);
    const full = value;
    value = record(await owner.call(() => options.metadata.beginPublication(request(transfer, full))), full);
    check(value.artifact.phase === 'publishing' && value.artifact.writer === full.artifact.writer);
    check(value.artifact.identity === full.artifact.identity && value.artifact.offset === full.artifact.bytes);
  }
  await publish(transfer, value);
}
