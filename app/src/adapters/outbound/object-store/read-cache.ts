import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readdir, rename, rm, statfs, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { OutputByteError } from '../../../ports/output-bytes.js';

/** Decision 068: about 512 MiB of published objects, least recently used first out. */
export const READ_CACHE_BYTES = 512 * 1024 * 1024;
/** The chart read bound (results: 32 MiB of metric windows); larger objects are never cached. */
export const READ_CACHE_ENTRY_BYTES = 32 * 1024 * 1024;
/** Fills running at once; a second miss for an object already filling reads from the store only. */
export const READ_CACHE_FILLS = 2;
const SLICE_BYTES = 65_536;
const INDEX_ENTRIES = 4096;
const NAME = /^[0-9a-f]{64}$/;
/** A cache file could not be read; never confused with a sink or deadline failure. */
class CacheFault extends Error {}

export interface ReadCacheOptions {
  /** A directory the cache owns outright; everything in it is disposable. */
  readonly directory: string;
  /** Decision 053's metadata floor: a fill must leave free space above the pool reserve plus this. */
  readonly floorBytes: number;
  readonly maxBytes?: number;
  readonly maxEntryBytes?: number;
  /** Test seam: free bytes on the cache's file system. */
  readonly freeBytes?: (directory: string) => Promise<number>;
}
/** One object being written into the cache while the store read streams it. */
export interface CacheFill {
  write(bytes: Uint8Array): Promise<void>;
  /** The store read finished and its SHA-256 matched: keep the entry if every byte landed. */
  commit(): Promise<void>;
  abort(): Promise<void>;
}
interface Live {
  readonly sha256: string;
  readonly bytes: number;
  readonly handle: FileHandle;
  readonly temporary: string;
  written: number;
  failed: boolean;
}
async function nativeFree(directory: string): Promise<number> {
  const space = await statfs(directory);
  return space.bavail * space.bsize;
}
async function quietly(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch {
    // The cache is disposable: a failed cleanup costs disk until the next start, never a read.
  }
}

/**
 * A bounded, digest-checked, disposable disk cache of whole published objects, keyed by their
 * recorded SHA-256 (decision 068). It holds no state of record: an entry is served only after its
 * bytes hash to the key, and any mismatch or I/O error drops it so the caller reads the store.
 */
export class ReadCache {
  /** Insertion order is recency order: a hit moves its key to the end. */
  private readonly entries = new Map<string, number>();
  private readonly filling = new Set<string>();
  /** Dropped while filling (a run's deletion): the fill must not land. */
  private readonly revoked = new Set<string>();
  private total = 0;
  private readonly maxBytes: number;
  private readonly maxEntryBytes: number;
  private readonly freeBytes: (directory: string) => Promise<number>;
  private constructor(private readonly options: ReadCacheOptions) {
    this.maxBytes = options.maxBytes ?? READ_CACHE_BYTES;
    this.maxEntryBytes = Math.min(options.maxEntryBytes ?? READ_CACHE_ENTRY_BYTES, this.maxBytes);
    this.freeBytes = options.freeBytes ?? nativeFree;
  }
  /** Creates the directory or re-indexes what a previous start left, oldest first, within the bound. */
  static async open(options: ReadCacheOptions): Promise<ReadCache> {
    const cache = new ReadCache(options);
    await mkdir(options.directory, { recursive: true, mode: 0o700 });
    await cache.index();
    return cache;
  }
  get usedBytes(): number {
    return this.total;
  }
  has(sha256: string): boolean {
    return this.entries.has(sha256);
  }
  private path(sha256: string): string {
    return join(this.options.directory, sha256);
  }
  private async index(): Promise<void> {
    const directory = this.options.directory;
    const names = await readdir(directory);
    if (names.length > INDEX_ENTRIES) {
      for (const name of names) await quietly(() => rm(join(directory, name), { recursive: true, force: true }));
      return;
    }
    const found: { name: string; bytes: number; mtimeMs: number }[] = [];
    for (const name of names) {
      const path = join(directory, name);
      const facts = NAME.test(name) ? await this.facts(path) : null;
      if (facts) found.push({ name, ...facts });
      else await quietly(() => rm(path, { recursive: true, force: true }));
    }
    found.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of found) this.add(entry.name, entry.bytes);
    await this.evict();
  }
  /** A regular, non-empty file within the entry bound; anything else is removed. */
  private async facts(path: string): Promise<{ bytes: number; mtimeMs: number } | null> {
    try {
      const stat = await lstat(path);
      return stat.isFile() && stat.size > 0 && stat.size <= this.maxEntryBytes
        ? { bytes: stat.size, mtimeMs: stat.mtimeMs }
        : null;
    } catch {
      return null;
    }
  }
  private add(sha256: string, bytes: number): void {
    this.entries.set(sha256, bytes);
    this.total += bytes;
  }
  /** Forgets and unlinks one entry; a reader with the file open keeps its bytes. */
  async drop(sha256: string): Promise<void> {
    if (this.filling.has(sha256)) this.revoked.add(sha256);
    const bytes = this.entries.get(sha256);
    if (bytes === undefined) return;
    this.entries.delete(sha256);
    this.total -= bytes;
    await quietly(() => unlink(this.path(sha256)));
  }
  private async evict(): Promise<void> {
    for (const [sha256] of this.entries) {
      if (this.total <= this.maxBytes) return;
      await this.drop(sha256);
    }
  }
  private async clear(): Promise<void> {
    for (const [sha256] of [...this.entries]) await this.drop(sha256);
  }
  /**
   * Streams a verified entry into `write`. The file is hashed once before any byte leaves, so a
   * damaged entry is dropped and reported as a miss (`false`); it is hashed again while streaming,
   * and a change between the passes drops it and fails the read as `integrity`.
   */
  async read(
    sha256: string,
    bytes: number,
    write: (bytes: Uint8Array) => Promise<void>,
    check: () => void,
  ): Promise<boolean> {
    if (this.entries.get(sha256) !== bytes) return false;
    let handle: FileHandle;
    try {
      handle = await open(this.path(sha256), 'r');
    } catch {
      await this.drop(sha256);
      return false;
    }
    try {
      if (!(await this.verified(handle, sha256, bytes, check))) {
        await this.drop(sha256);
        return false;
      }
      if (this.entries.delete(sha256)) this.entries.set(sha256, bytes);
      await this.serve(handle, { sha256, bytes }, write, check);
      return true;
    } finally {
      await quietly(() => handle.close());
    }
  }
  /** The second pass: bytes have reached the sink, so a fault now fails the read instead of missing. */
  private async serve(
    handle: FileHandle,
    entry: { sha256: string; bytes: number },
    write: (bytes: Uint8Array) => Promise<void>,
    check: () => void,
  ): Promise<void> {
    let digest: string;
    try {
      digest = await this.stream(handle, entry.bytes, write, check);
    } catch (error) {
      if (!(error instanceof CacheFault)) throw error;
      await this.drop(entry.sha256);
      throw new OutputByteError('io');
    }
    if (digest !== entry.sha256) {
      await this.drop(entry.sha256);
      throw new OutputByteError('integrity');
    }
  }
  private async verified(handle: FileHandle, sha256: string, bytes: number, check: () => void): Promise<boolean> {
    try {
      const size = await handle.stat().then(
        (stat) => stat.size,
        () => -1,
      );
      if (size !== bytes) return false;
      return (await this.stream(handle, bytes, async () => undefined, check)) === sha256;
    } catch (error) {
      if (error instanceof CacheFault) return false;
      throw error;
    }
  }
  /** One sequential pass from offset 0; returns the SHA-256 of what was read. */
  private async stream(
    handle: FileHandle,
    bytes: number,
    write: (bytes: Uint8Array) => Promise<void>,
    check: () => void,
  ): Promise<string> {
    const hash = createHash('sha256');
    for (let offset = 0; offset < bytes;) {
      check();
      const slice = Buffer.allocUnsafe(Math.min(SLICE_BYTES, bytes - offset));
      const bytesRead = await handle.read(slice, 0, slice.byteLength, offset).then(
        (done) => done.bytesRead,
        () => -1,
      );
      if (bytesRead !== slice.byteLength) throw new CacheFault();
      hash.update(slice);
      await write(slice);
      offset += bytesRead;
    }
    return hash.digest('hex');
  }
  /**
   * A fill for a miss, or undefined when the object is too large, already cached or filling, the
   * fill slots are taken, or writing it would bring free space to the backend's reserve tier
   * (decision 053), in which case the cache also gives back everything it holds.
   */
  async fill(sha256: string, bytes: number, reserveBytes: number): Promise<CacheFill | undefined> {
    if (!NAME.test(sha256) || bytes < 1 || bytes > this.maxEntryBytes) return undefined;
    if (this.entries.has(sha256) || this.filling.has(sha256) || this.filling.size >= READ_CACHE_FILLS) return undefined;
    this.filling.add(sha256);
    try {
      if ((await this.freeBytes(this.options.directory)) - bytes <= reserveBytes + this.options.floorBytes) {
        await this.clear();
        this.release(sha256);
        return undefined;
      }
      const temporary = join(this.options.directory, `.fill-${randomBytes(8).toString('hex')}`);
      const handle = await open(temporary, 'wx', 0o600);
      return this.writer({ sha256, bytes, handle, temporary, written: 0, failed: false });
    } catch {
      this.release(sha256);
      return undefined;
    }
  }
  private release(sha256: string): void {
    this.filling.delete(sha256);
    this.revoked.delete(sha256);
  }
  private writer(live: Live): CacheFill {
    const finish = async (keep: boolean) => {
      await quietly(() => live.handle.close());
      try {
        if (keep && !live.failed && live.written === live.bytes && !this.revoked.has(live.sha256)) {
          await rename(live.temporary, this.path(live.sha256));
          if (!this.entries.has(live.sha256)) this.add(live.sha256, live.bytes);
          await this.evict();
        } else await quietly(() => unlink(live.temporary));
      } catch {
        await quietly(() => unlink(live.temporary));
      } finally {
        this.release(live.sha256);
      }
    };
    return {
      write: async (chunk) => {
        if (live.failed) return;
        try {
          const { bytesWritten } = await live.handle.write(chunk, 0, chunk.byteLength, live.written);
          live.written += bytesWritten;
          if (bytesWritten !== chunk.byteLength || live.written > live.bytes) live.failed = true;
        } catch {
          live.failed = true;
        }
      },
      commit: () => finish(true),
      abort: () => finish(false),
    };
  }
}

/** What `cachedRead` needs of one captured published read. */
export interface CachedRange {
  readonly sha256: string;
  readonly bytes: number;
  readonly start: number;
  readonly endExclusive: number;
  write(bytes: Uint8Array): Promise<void>;
}
/**
 * A whole-object read through the cache: a verified hit makes no store request; a miss streams the
 * store read into the caller and a fill at once, and the fill lands only after the store read's own
 * SHA-256 check passed. Ranged reads always go to the store.
 */
export async function cachedRead(
  cache: ReadCache,
  range: CachedRange,
  job: { check(): void; readonly reserveBytes: number },
  fetch: (write: (bytes: Uint8Array) => Promise<void>) => Promise<void>,
): Promise<void> {
  if (range.start !== 0 || range.endExclusive !== range.bytes || range.bytes === 0) return fetch(range.write);
  if (await cache.read(range.sha256, range.bytes, range.write, () => job.check())) return;
  const fill = await cache.fill(range.sha256, range.bytes, job.reserveBytes);
  if (!fill) return fetch(range.write);
  try {
    await fetch(async (chunk) => {
      await range.write(chunk);
      await fill.write(chunk);
    });
  } catch (error) {
    await fill.abort();
    throw error;
  }
  await fill.commit();
}
