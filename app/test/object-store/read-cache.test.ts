import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { READ_CACHE_FILLS, ReadCache } from '../../src/adapters/outbound/object-store/read-cache.js';
import type { ReadCacheOptions } from '../../src/adapters/outbound/object-store/read-cache.js';
import { OutputByteError } from '../../src/ports/output-bytes.js';

let directory: string;
beforeEach(async () => { directory = join(await mkdtemp(join(tmpdir(), 'beetle-read-cache-')), 'cache'); });
afterEach(async () => { await rm(join(directory, '..'), { recursive: true, force: true }); });

const GiB = 1024 ** 3;
const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex');
const body = (length: number, seed: number) => Buffer.alloc(length, seed);
const open = (options: Partial<ReadCacheOptions> = {}) =>
  ReadCache.open({ directory, floorBytes: 256, freeBytes: async () => 10 * GiB, ...options });
async function put(cache: ReadCache, value: Buffer, reserve = 0): Promise<boolean> {
  const fill = await cache.fill(sha(value), value.length, reserve);
  if (!fill) return false;
  for (let offset = 0; offset < value.length; offset += 40_000) await fill.write(value.subarray(offset, offset + 40_000));
  await fill.commit();
  return cache.has(sha(value));
}
async function get(cache: ReadCache, value: Buffer): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  const hit = await cache.read(sha(value), value.length, async (bytes) => void parts.push(Buffer.from(bytes)), () => undefined);
  return hit ? Buffer.concat(parts) : null;
}

it('misses, fills, then serves the verified bytes from disk', async () => {
  const cache = await open(); const value = body(150_000, 7);
  expect(await get(cache, value)).toBeNull();
  expect(await put(cache, value)).toBe(true);
  expect((await get(cache, value))?.equals(value)).toBe(true);
  expect(cache.usedBytes).toBe(150_000);
  expect(await readdir(directory)).toEqual([sha(value)]);
});
it('evicts least recently used entries by bytes, and a hit renews an entry', async () => {
  const cache = await open({ maxBytes: 250 });
  const [a, b, c] = [body(100, 1), body(100, 2), body(100, 3)];
  await put(cache, a); await put(cache, b);
  expect(await get(cache, a)).not.toBeNull(); // a is now newer than b
  await put(cache, c);
  expect([cache.has(sha(a)), cache.has(sha(b)), cache.has(sha(c))]).toEqual([true, false, true]);
  expect(cache.usedBytes).toBe(200);
  expect((await readdir(directory)).sort()).toEqual([sha(a), sha(c)].sort());
});
it('never caches an object above the entry bound', async () => {
  const cache = await open({ maxBytes: 1000, maxEntryBytes: 100 });
  expect(await cache.fill(sha(body(101, 1)), 101, 0)).toBeUndefined();
});
it('drops a corrupt or truncated entry and reports a miss before any byte reaches the caller', async () => {
  const cache = await open(); const value = body(70_000, 4);
  await put(cache, value);
  const damaged = Buffer.from(value); damaged.writeUInt8(damaged.readUInt8(69_999) ^ 1, 69_999);
  await writeFile(join(directory, sha(value)), damaged);
  const parts: Uint8Array[] = [];
  expect(await cache.read(sha(value), value.length, async (bytes) => void parts.push(bytes), () => undefined)).toBe(false);
  expect(parts).toHaveLength(0); expect(cache.has(sha(value))).toBe(false); expect(await readdir(directory)).toEqual([]);
  await put(cache, value); await writeFile(join(directory, sha(value)), value.subarray(0, 10));
  expect(await get(cache, value)).toBeNull(); expect(cache.usedBytes).toBe(0);
});
it('treats a vanished entry (deleted cache) as a miss and refills it', async () => {
  const cache = await open(); const value = body(1000, 5);
  await put(cache, value); await rm(directory, { recursive: true });
  expect(await get(cache, value)).toBeNull(); expect(cache.has(sha(value))).toBe(false);
  expect(await put(cache, value)).toBe(false); // the directory is gone: the fill is refused, never an error
});
it('passes a caller cancellation through instead of treating it as a miss', async () => {
  const cache = await open(); const value = body(1000, 6); await put(cache, value);
  await expect(cache.read(sha(value), value.length, async () => undefined, () => { throw new OutputByteError('cancelled'); })).rejects.toMatchObject({ code: 'cancelled' });
  expect(cache.has(sha(value))).toBe(true);
});
it('keeps one fill per object and at most two at once; an aborted or short fill leaves nothing', async () => {
  const cache = await open(); const [a, b, c] = [body(10, 1), body(10, 2), body(10, 3)];
  const first = await cache.fill(sha(a), 10, 0);
  expect(first).toBeDefined(); expect(await cache.fill(sha(a), 10, 0)).toBeUndefined();
  const second = await cache.fill(sha(b), 10, 0);
  expect(READ_CACHE_FILLS).toBe(2); expect(await cache.fill(sha(c), 10, 0)).toBeUndefined();
  await first!.write(a.subarray(0, 5)); await first!.commit();
  await second!.write(b); await second!.abort();
  expect([cache.has(sha(a)), cache.has(sha(b))]).toEqual([false, false]);
  expect(await readdir(directory)).toEqual([]);
  expect(await put(cache, c)).toBe(true);
});
it('lets a drop during a fill (a run deletion) win over the fill', async () => {
  const cache = await open(); const value = body(10, 9);
  const fill = await cache.fill(sha(value), 10, 0); await fill!.write(value);
  await cache.drop(sha(value)); await fill!.commit();
  expect(cache.has(sha(value))).toBe(false); expect(await readdir(directory)).toEqual([]);
});
it('refuses a fill that would reach the reserve tier and gives back what it holds', async () => {
  let free = 10 * GiB; const cache = await open({ freeBytes: async () => free }); const value = body(100, 1);
  await put(cache, value);
  free = 1000 + 256 + 100; // reserve 1000 + floor 256 + this object: nothing above the line
  expect(await put(cache, body(100, 2), 1000)).toBe(false);
  expect(cache.usedBytes).toBe(0); expect(await readdir(directory)).toEqual([]);
});
it('re-indexes entries a previous start left within the bound and removes anything else', async () => {
  const first = await open(); const value = body(500, 3); await put(first, value);
  await writeFile(join(directory, '.fill-0123456789abcdef'), 'partial');
  await writeFile(join(directory, 'notes.txt'), 'foreign');
  const again = await open();
  expect(again.usedBytes).toBe(500); expect((await get(again, value))?.equals(value)).toBe(true);
  expect(await readdir(directory)).toEqual([sha(value)]);
  const small = await open({ maxBytes: 100 });
  expect(small.usedBytes).toBe(0); expect(await readdir(directory)).toEqual([]);
});
