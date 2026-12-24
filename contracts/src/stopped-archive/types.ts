import type { LiveMetricArchivePrefix, LiveMetricScope, LiveMetricSubset } from '../api/index.js';

export type ArchiveLane = 'data' | 'index' | 'target';

/** Positional reads of one captured extent. The caller owns identity, custody and closing. */
export interface RangeSource {
  read(lane: ArchiveLane, buffer: Uint8Array, position: number): Promise<number>;
}
/** Incremental SHA-256 supplied by the host: this package uses no Node built-in. */
export interface ArchiveHasher {
  update(bytes: Uint8Array): void;
  digest(): string;
}
export type ArchiveHasherFactory = () => ArchiveHasher;

export type ArchiveScanReason = 'integrity' | 'invalid_options' | 'output_limit' | 'missing';
export class ArchiveScanError extends Error {
  constructor(readonly reason: ArchiveScanReason) {
    super(`Archive scan ${reason}`);
    this.name = 'ArchiveScanError';
  }
}

/** What the scan needs from its host: reads, hashing and the deadline/cancellation check. */
export interface ArchiveHost {
  readonly source: RangeSource;
  readonly hasher: ArchiveHasherFactory;
  check(): void;
}
export interface ArchiveScanOptions {
  readonly prefix: LiveMetricArchivePrefix;
  readonly scope: LiveMetricScope;
  readonly producerEpoch: string;
  readonly subset: LiveMetricSubset;
  readonly subsetDigest: string;
  /** Adds every endpoint's figures. Only for a reader that understands them: an older one refuses the history. */
  readonly endpoints?: boolean;
}
