import { afterEach, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { InsufficientSpaceError } from '../types.js';
import { upgradeNative } from '../upgrade/files.js';
import { defaultBackupLimits } from '../upgrade/backup.js';
import { copyBytes } from '../upgrade/space.js';
import { upgradeSpaceRequired } from '../../../app/src/domain/upgrade-checks/index.js';
import { code, prepared, setup, snapshot } from './upgrade-fixture.js';
import type { Setup } from './upgrade-fixture.js';

// Decision 071: `setup upgrade prepare` refuses before the receipt and the copy when the upgrade
// directory's volume cannot hold the copy plus its margin (10 %, at least 256 MiB).
afterEach(() => vi.restoreAllMocks());

const statfs = upgradeNative.statfs;
/** Reports `free` bytes on every volume, in 4 KiB blocks rounded down; records each path asked. */
function freeSpace(free: number, asked: string[] = []) {
  return vi.spyOn(upgradeNative, 'statfs').mockImplementation((async (path: string, options: { bigint: true }) => {
    asked.push(String(path));
    const real = await statfs(path, options);
    return { ...real, bsize: 4096n, bavail: BigInt(Math.floor(free / 4096)) };
  }) as typeof upgradeNative.statfs);
}
// Read-only inspection before the check adds an empty WAL and its index to the root.
const SLACK = 1024 ** 2;
const operation = () => ({ signal: new AbortController().signal, deadline: performance.now() + 30_000 });
const needed = async (e: Setup) =>
  upgradeSpaceRequired(
    await copyBytes({ root: e.root, extras: [{ path: e.extra }], limits: defaultBackupLimits, operation: operation() }),
  );

it('checks the upgrade directory volume and prepares when the copy and its margin fit', async () => {
  const e = await setup();
  const asked: string[] = [];
  freeSpace((await needed(e)) + SLACK, asked);
  expect(await prepared(e)).toMatchObject({ status: 'awaiting_activation' });
  // Before the first operation the upgrade directory does not exist yet: its parent is asked.
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every((path) => path === join(e.outside, 'upgrade') || path === e.outside)).toBe(true);
}, 60_000);

it('refuses insufficient_space when the volume is short, before writing anything', async () => {
  const e = await setup();
  const required = await needed(e);
  expect(required).toBeGreaterThanOrEqual(256 * 1024 ** 2);
  const before = await snapshot(e.root);
  freeSpace(required - SLACK);
  const refused = await prepared(e).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(InsufficientSpaceError);
  const { items, requiredBytes, freeBytes } = refused as InsufficientSpaceError;
  expect(items).toEqual(['insufficient_space']);
  expect(requiredBytes).toBeGreaterThanOrEqual(required);
  expect(requiredBytes).toBeLessThan(required + SLACK);
  expect(freeBytes).toBeLessThan(requiredBytes);
  expect(await snapshot(e.root)).toEqual(before);
  vi.restoreAllMocks();
  expect(await e.run('status')).toMatchObject({ status: 'none' });
  expect(await e.run('prepare')).toMatchObject({ status: 'awaiting_activation' });
}, 60_000);

it('counts a resumed operation’s partial copy as free, since the copy replaces it', async () => {
  const e = await setup();
  const rename = upgradeNative.rename;
  const failure = vi.spyOn(upgradeNative, 'rename').mockImplementation(async (from, to) => {
    if (String(to).endsWith(`${'/'}backup`)) throw new Error('synthetic publication failure');
    return rename(from, to);
  });
  await expect(prepared(e)).rejects.toThrow('synthetic');
  failure.mockRestore();
  expect(await e.run('status')).toMatchObject({ status: 'backing_up' });
  const required = await needed(e);
  // The partial copy is about as large as the copy, so without it the volume would be short.
  freeSpace(required - 256 * 1024);
  expect(await code(e.run('prepare'))).toBe('resolved');
  expect(await e.run('status')).toMatchObject({ status: 'awaiting_activation' });
}, 60_000);
