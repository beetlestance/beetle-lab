import type { BigIntStats } from 'node:fs';

/**
 * What one guard scan learned about a directory's entries. A later scan replays the listing
 * instead of re-reading the directory while the directory itself proves it did not change; it
 * still stats every entry, so file growth is measured on every scan.
 */
export interface CachedEntry {
  readonly name: string;
  readonly ino: bigint;
  readonly directory: boolean;
}
export interface CachedDirectory {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  /** Wall clock (ms) taken before the directory was opened. */
  readonly listedAtMs: number;
  readonly entries: readonly CachedEntry[];
}
/**
 * A listing is replayed only while the directory has been quiet for this long before the listing
 * began (a coarse filesystem timestamp cannot hide a change then) and for at most this long after
 * it. The second bound makes a filesystem whose directory timestamps do not move cost one
 * re-listing per window, the guard's 2 s freshness TTL, instead of hiding new files.
 */
export const LISTING_WINDOW_MS = 2000;
const MAX_CACHED_OUTPUTS = 64;
const nanosecondsPerMillisecond = 1_000_000n;

export function directoryUnchanged(node: CachedDirectory, stat: BigIntStats, nowMs: number): boolean {
  if (stat.dev !== node.dev || stat.ino !== node.ino) return false;
  if (stat.mtimeNs !== node.mtimeNs || stat.ctimeNs !== node.ctimeNs) return false;
  if (nowMs < node.listedAtMs || nowMs - node.listedAtMs >= LISTING_WINDOW_MS) return false;
  const changedMs = Number((stat.ctimeNs > stat.mtimeNs ? stat.ctimeNs : stat.mtimeNs) / nanosecondsPerMillisecond);
  return changedMs + LISTING_WINDOW_MS <= node.listedAtMs;
}
/** The listings of one output directory, keyed by absolute directory path. */
export class OutputCache {
  private nodes = new Map<string, CachedDirectory>();
  get(path: string): CachedDirectory | undefined {
    return this.nodes.get(path);
  }
  /** Replaced only by a complete pass, so a failed scan never leaves a partial listing behind. */
  commit(nodes: Map<string, CachedDirectory>): void {
    this.nodes = nodes;
  }
}
// Recovered runs reattach up to 64; the least recently scanned output directory is dropped first.
const outputs = new Map<string, OutputCache>();
export function outputCache(directory: string): OutputCache {
  let cache = outputs.get(directory);
  if (cache) outputs.delete(directory);
  else cache = new OutputCache();
  outputs.set(directory, cache);
  if (outputs.size > MAX_CACHED_OUTPUTS) outputs.delete(outputs.keys().next().value as string);
  return cache;
}
/** The cached listing is stale (an entry was replaced or removed); the scan repeats without it. */
export class CacheStale extends Error {
  constructor() {
    super('Output scan cache stale');
  }
}
