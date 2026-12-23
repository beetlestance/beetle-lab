import type { ClientResult } from '@beetle/contracts';
import { SOURCE_BUNDLE_BYTES, SOURCE_BUNDLE_ENTRIES } from '@beetle/contracts/output-source';
import type { SourceBundleRequest } from '@beetle/contracts/output-source';
import type { OutputBinding } from '../../domain/output-owner/index.js';
import { OUTPUT_APPEND_BYTES } from '../../ports/output-bytes.js';
import type { OutputFileRecord } from '../../ports/output-bytes.js';
import { appendBlock, stageArtifact, yieldSlice } from './artifact.js';
import type { ArtifactTransfer } from './artifact.js';
import { client, sourceReply } from './source.js';
import { BundleReader } from './unpack.js';
import { requireTransfer as check, fail } from './errors.js';

type FileRecord = OutputFileRecord<OutputBinding>;
interface Receiving {
  transferOf: (ordinal: number) => ArtifactTransfer;
  records: FileRecord[];
  /** Bytes staged and recorded by this pass. */
  received: number;
}

function unfinished(value: FileRecord): boolean {
  return value.artifact.phase === 'transferring' && value.artifact.offset < value.artifact.bytes;
}
/** The next missing bytes in manifest order, up to one bundle. */
function plan(pending: readonly FileRecord[]) {
  const entries: SourceBundleRequest['entries'][number][] = [];
  let free = SOURCE_BUNDLE_BYTES;
  for (const { artifact } of pending.slice(0, SOURCE_BUNDLE_ENTRIES)) {
    if (!free) break;
    const length = Math.min(free, artifact.bytes - artifact.offset);
    entries.push({ artifactId: artifact.artifactId, offset: artifact.offset, length });
    free -= length;
  }
  return entries;
}
/**
 * Stages one entry. Progress is recorded once per block, so a restart repeats at most one. False
 * when the stream ended first; whatever arrived is already kept.
 */
async function store(
  state: Receiving,
  reader: BundleReader,
  entry: SourceBundleRequest['entries'][number],
): Promise<boolean> {
  if (!(await reader.header(entry))) return false;
  const index = state.records.findIndex((value) => value.artifact.artifactId === entry.artifactId);
  let value = state.records[index]!;
  const transfer = state.transferOf(value.artifact.ordinal);
  value = state.records[index] = await stageArtifact(transfer, value);
  const end = entry.offset + entry.length;
  // Preparation may find more on disk than was recorded (a stop between a write and its record).
  // Those bytes are skipped here, as the piece method skips them; publication hashes the whole file.
  // Preparation itself may give the file up, which puts it back at offset 0: the whole entry is then read past.
  const staged = value.artifact.phase === 'damaged' ? 0 : Math.min(end, value.artifact.offset) - entry.offset;
  check(staged >= 0);
  // Preparation has recorded them, so they count as progress of this bundle.
  state.received += staged;
  if ((await reader.take(staged)).byteLength < staged) return false;
  let taken = staged;
  while (value.artifact.phase === 'transferring' && value.artifact.offset < end) {
    const wanted = Math.min(OUTPUT_APPEND_BYTES, end - value.artifact.offset);
    const block = await reader.take(wanted);
    taken += block.byteLength;
    transfer.owner.check();
    if (block.byteLength) {
      value = state.records[index] = await appendBlock(transfer, value, block);
      state.received += block.byteLength;
    }
    if (block.byteLength < wanted) return false;
  }
  if (value.artifact.phase !== 'damaged') return true;
  // A file given up: its remaining bytes are read past, so the next entry can be taken.
  return (await reader.take(entry.length - taken)).byteLength === entry.length - taken;
}
async function unpack(state: Receiving, request: SourceBundleRequest, bytes: AsyncIterable<Uint8Array>) {
  const reader = new BundleReader(bytes);
  for (const entry of request.entries) if (!(await store(state, reader, entry))) return;
  await reader.finished();
}

/** One entry is damaged at the agent: only pieces tell which. */
function damagedEntry(reply: ClientResult<unknown>): boolean {
  return !reply.ok && reply.error.protocol?.reason === 'source_damaged';
}
/**
 * A bundle that failed without bringing anything may be one the agent cannot build within the call's
 * time, so pieces are tried instead. A refusal about the source (below 500) is not such a failure.
 */
function failedToDeliver(reply: ClientResult<unknown>): boolean {
  if (reply.ok) return false;
  const { kind, status = 0 } = reply.error;
  return kind === 'transport' || kind === 'timeout' || kind === 'response' || (kind === 'protocol' && status >= 500);
}
/** One bundle. False when the caller should take pieces instead. */
async function receive(state: Receiving, pending: readonly FileRecord[]): Promise<boolean> {
  const transfer = state.transferOf(pending[0]!.artifact.ordinal);
  const { options, owner, key } = transfer;
  const output = client(options, owner, key.binding);
  if (!output.sourceBundle) return false;
  const request: SourceBundleRequest = {
    version: 1,
    manifestDigest: key.manifestDigest,
    sourceDigest: key.sourceDigest,
    entries: plan(pending),
  };
  const before = state.received;
  let refused: { error: unknown } | undefined;
  const reply = await owner.call(() =>
    output.sourceBundle!(
      request,
      (bytes) =>
        unpack(state, request, bytes).catch((error: unknown) => {
          refused = { error };
          throw error;
        }),
      owner.controller.signal,
    ),
  );
  if (refused) throw refused.error;
  owner.check();
  // What arrived before a dropped connection is recorded, so the next bundle starts after it.
  if (state.received > before) return true;
  if (failedToDeliver(reply) || damagedEntry(reply) || sourceReply(reply, key.binding) === 'unsupported') return false;
  fail('transport');
}

/**
 * Stages the missing bytes of all artifacts from bundles of a few MB. Returns the records as they
 * now stand; anything still unfinished goes through `sourceChunk`, which every agent has.
 */
export async function receiveBundles(
  transferOf: (ordinal: number) => ArtifactTransfer,
  records: readonly FileRecord[],
): Promise<FileRecord[]> {
  const state: Receiving = { transferOf, records: [...records], received: 0 };
  let from: { at: number; offset: number } | undefined;
  for (;;) {
    const pending = state.records.filter(unfinished);
    if (!pending.length) break;
    const { clock } = transferOf(pending[0]!.artifact.ordinal);
    from ??= { at: clock(), offset: 0 };
    yieldSlice(transferOf(pending[0]!.artifact.ordinal), from, state.received);
    if (!(await receive(state, pending))) break;
  }
  return state.records;
}
