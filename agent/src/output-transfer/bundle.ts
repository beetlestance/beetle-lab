import { constants, createGzip } from 'node:zlib';
import type { Gzip } from 'node:zlib';
import { once } from 'node:events';
import {
  captureSourceBundleRequest,
  sourceBundleHeader,
  SOURCE_BUNDLE_WIRE_BYTES,
  SOURCE_RANGE_BYTES,
} from '@beetle/contracts/output-source';
import type { Owned, SourceBundleEntry, SourceBundleRequest, SourceEnvelope } from '@beetle/contracts/output-source';
import { executionArtifacts } from '@beetle/contracts';
import type { Artifact } from '@beetle/contracts';
import type { ProducerLease } from '../producer-gate/index.js';
import type { Scope } from '../admission/index.js';
import type { OutputSourceReaderOptions } from './types.js';
import type { Budget } from './budget.js';
import { declaredArtifact, readBytes } from './range.js';
import { readSource } from './source.js';
import { OutputTransferError } from './errors.js';

export function bundleRequest(input: unknown): Owned<SourceBundleRequest> {
  try {
    return captureSourceBundleRequest(input);
  } catch {
    throw new OutputTransferError('invalid_input');
  }
}
/** The request must name the sealed manifest and source this agent holds. */
export function matching(
  expected: { manifestDigest: string; sourceDigest: string },
  envelope: Owned<SourceEnvelope>,
): void {
  if (expected.manifestDigest !== envelope.manifest.manifestDigest || expected.sourceDigest !== envelope.sourceDigest)
    throw new OutputTransferError('conflict');
}

/** Compresses as ranges arrive, so only the compressed bundle is held, never the raw files. */
class Bundle {
  private readonly gzip: Gzip = createGzip({ level: constants.Z_BEST_SPEED });
  private readonly parts: Buffer[] = [];
  private size = 0;
  private readonly done: Promise<unknown>;
  constructor() {
    this.gzip.on('data', (part: Buffer) => {
      this.size += part.byteLength;
      this.parts.push(part);
    });
    this.done = once(this.gzip, 'end');
    void this.done.catch(() => {});
  }
  async write(bytes: Uint8Array | string): Promise<void> {
    if (this.size > SOURCE_BUNDLE_WIRE_BYTES) throw new OutputTransferError('unavailable');
    if (!this.gzip.write(bytes)) await once(this.gzip, 'drain');
  }
  async end(): Promise<Buffer> {
    this.gzip.end();
    await this.done;
    if (this.size > SOURCE_BUNDLE_WIRE_BYTES) throw new OutputTransferError('unavailable');
    return Buffer.concat(this.parts, this.size);
  }
  close(): void {
    this.gzip.destroy();
  }
}

export interface BundleItem {
  readonly entry: SourceBundleEntry;
  readonly artifact: Readonly<Artifact>;
}

/** `read` returns exactly the checked range it was asked for, one bounded native read at a time. */
export async function writeBundle(
  items: readonly BundleItem[],
  read: (artifact: Readonly<Artifact>, offset: number, length: number) => Promise<Uint8Array>,
): Promise<Buffer> {
  const bundle = new Bundle();
  try {
    for (const { entry, artifact } of items) {
      await bundle.write(sourceBundleHeader(entry));
      for (let at = entry.offset; at < entry.offset + entry.length;) {
        const bytes = await read(artifact, at, Math.min(SOURCE_RANGE_BYTES, entry.offset + entry.length - at));
        await bundle.write(bytes);
        at += bytes.byteLength;
      }
    }
    return await bundle.end();
  } finally {
    bundle.close();
  }
}

/** The admitted service call a bundle runs in. */
export interface BundleCall {
  readonly key: Readonly<Scope>;
  readonly budget: Budget;
  readonly outer: ProducerLease;
}
/**
 * A lease holds at most four native originals, so each range takes its own lease. A poisoned range
 * also poisons the call's lease, which keeps its service slot.
 */
async function ranged<T>(
  gate: OutputSourceReaderOptions['gate'],
  call: BundleCall,
  work: (lease: ProducerLease) => Promise<T>,
): Promise<T> {
  const lease = gate.acquire(call.key);
  try {
    await lease.ready();
    return await work(lease);
  } finally {
    if (!lease.finish()) call.outer.poison();
  }
}
/** Every entry must be a declared artifact and lie inside it, before anything is read. */
export async function readBundle(
  options: OutputSourceReaderOptions,
  expected: Owned<SourceBundleRequest>,
  call: BundleCall,
): Promise<Buffer> {
  const { source, envelope } = await readSource(options.journal, call.key, call.budget);
  matching(expected, envelope);
  const declared = executionArtifacts(envelope.manifest.result);
  const items = expected.entries.map((entry) => {
    const artifact = declaredArtifact(declared, entry);
    if (entry.offset + entry.length > artifact.bytes) throw new OutputTransferError('invalid_input');
    return { entry, artifact };
  });
  const paths = declared.map((value) => value.relativePath);
  const value = await writeBundle(items, (artifact, offset, length) =>
    ranged(options.gate, call, (lease) => {
      const { deadline, signal } = call.budget;
      const range = { root: source.root, artifact, declared: paths, offset, length, deadline, signal };
      return readBytes(options.readRange, range, call.budget, lease);
    }),
  );
  call.budget.check();
  return value;
}
