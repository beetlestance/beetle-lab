import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateApi } from '@beetle/contracts/api';
import { probeDataRoot } from '../../src/adapters/outbound/storage-probe/index.js';
import { storageChecker } from '../../src/adapters/inbound/http/installation-status/storage-check.js';
import { STORAGE_COMMITS } from '../../src/domain/storage-probe/index.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function root() {
  const path = await mkdtemp(join(tmpdir(), 'beetle-storage-check-'));
  roots.push(path);
  return path;
}

it('times durable commits in a private directory under the data root and removes it', async () => {
  const dataRoot = await root();
  const report = await probeDataRoot(dataRoot);
  expect(report).toBeDefined();
  expect(report!.commits).toBeGreaterThan(0);
  expect(report!.commits).toBeLessThanOrEqual(STORAGE_COMMITS);
  expect(validateApi('StorageCheck', { status: 'storage_checked', ...report }).ok).toBe(true);
  expect(await readdir(dataRoot)).toEqual([]);
});

it('reports slow from the shared decision 042 rule and nothing when the probe cannot run', async () => {
  const dataRoot = await root();
  const slow = await probeDataRoot(dataRoot, async () =>
    Array.from({ length: STORAGE_COMMITS }, (_, i) => (i === 29 ? 584 : 97)),
  );
  expect(slow).toEqual({ commits: 30, p50Ms: 97, p99Ms: 584, targetMs: 100, slow: true });
  const failed = await probeDataRoot(dataRoot, async () => {
    throw new Error('synthetic disk failure');
  });
  expect(failed).toBeUndefined();
  expect(await probeDataRoot(join(dataRoot, 'missing'))).toBeUndefined();
  expect(await readdir(dataRoot)).toEqual([]);
});

it('runs one check at a time, answers unmeasured past its deadline and without a data root', async () => {
  expect(await storageChecker(undefined)()).toEqual({ status: 'storage_unmeasured' });
  let finish: (() => void) | undefined;
  const report = { commits: 30, p50Ms: 1, p99Ms: 2, targetMs: 100 as const, slow: false };
  const check = storageChecker(() => new Promise((resolve) => (finish = () => resolve(report))), 20);
  expect(await check()).toEqual({ status: 'storage_unmeasured' });
  // The timed-out probe still holds the disk: another check waits for it to end.
  await expect(check()).rejects.toMatchObject({ code: 'rate_limited' });
  finish!();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const quick = storageChecker(async () => report);
  expect(await quick()).toEqual({ status: 'storage_checked', ...report });
  await expect(check()).resolves.toEqual({ status: 'storage_unmeasured' });
});
