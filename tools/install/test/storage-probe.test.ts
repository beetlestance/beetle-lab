import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { setupAction, storageArguments } from '../compose/index.js';
import {
  checkStorage,
  sqliteCommitProbe,
  storageReport,
  STORAGE_COMMITS,
  STORAGE_P99_TARGET_MS,
} from '../src/storage.js';
import type { CommitProbe } from '../src/storage.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function volume(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'beetle-storage-probe-'));
  roots.push(root);
  return root;
}
const operation = () => ({ signal: new AbortController().signal, deadline: performance.now() + 30_000 });
const fixed =
  (ms: (index: number) => number, count = STORAGE_COMMITS): CommitProbe =>
  async () =>
    Array.from({ length: count }, (_, index) => ms(index));

it('warns about a slow data volume and still completes setup', async () => {
  const root = await volume();
  const lines: string[] = [];
  const seen: string[] = [];
  const slow: CommitProbe = async (directory, context) => {
    seen.push(directory);
    return fixed((index) => (index === 29 ? 584 : 97))(directory, context);
  };
  const report = await checkStorage({
    parent: join(root, 'maintenance'),
    operation: operation(),
    probe: slow,
    write: (text) => lines.push(text),
  });
  expect(report).toEqual({ commits: 30, p50Ms: 97, p99Ms: 584, targetMs: STORAGE_P99_TARGET_MS, slow: true });
  expect(lines.join('')).toMatch(/^storage_slow p50=97ms p99=584ms commits=30\n/u);
  expect(lines.join('')).toContain('Storage is slow');
  expect(seen[0]!.startsWith(join(root, 'maintenance', '.storage-probe-'))).toBe(true);
  // The probe's directory is gone; `maintenance/` is a name the installation already accepts.
  expect(await readdir(join(root, 'maintenance'))).toEqual([]);
});

it('stays quiet on a normal-speed volume, measured with real synchronous=FULL commits', async () => {
  const root = await volume();
  const lines: string[] = [];
  const quiet = await checkStorage({
    parent: root,
    operation: operation(),
    probe: fixed((index) => 2 + (index % 5)),
    write: (text) => lines.push(text),
  });
  expect(quiet).toMatchObject({ commits: 30, p50Ms: 4, p99Ms: 6, slow: false });
  const samples = await sqliteCommitProbe(root, operation());
  expect(samples).toHaveLength(STORAGE_COMMITS);
  expect(samples.every((ms) => Number.isFinite(ms) && ms >= 0)).toBe(true);
  expect(lines).toEqual([]);
});

it('treats a probe cut short by its time budget as slow and a failed probe as unmeasured', async () => {
  expect(storageReport([900, 950, 1000, 1100])).toMatchObject({ commits: 4, slow: true });
  expect(storageReport([])).toMatchObject({ commits: 0, p99Ms: 0, slow: true });
  const lines: string[] = [];
  const failing: CommitProbe = async () => {
    throw new Error('disk full');
  };
  const root = await volume();
  await expect(
    checkStorage({ parent: root, operation: operation(), probe: failing, write: (text) => lines.push(text) }),
  ).resolves.toBeUndefined();
  expect(lines).toEqual(['storage_unmeasured\n']);
  expect(await readdir(root)).toEqual([]);
});

it('still ends on cancellation', async () => {
  const controller = new AbortController();
  controller.abort();
  const root = await volume();
  await expect(
    checkStorage({ parent: root, operation: { signal: controller.signal, deadline: performance.now() + 30_000 } }),
  ).rejects.toMatchObject({ code: 'cancelled' });
});

it('parses `setup check-storage` exactly', () => {
  expect(storageArguments(['check-storage'])).toBe(true);
  expect(storageArguments([])).toBe(false);
  expect(setupAction(['check-storage'])).toBeUndefined();
  expect(() => storageArguments(['check-storage', '--fix'])).toThrow(
    expect.objectContaining({ code: 'invalid_input' }),
  );
});
