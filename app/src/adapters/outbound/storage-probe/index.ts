import { mkdtemp, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  STORAGE_BUDGET_MS,
  STORAGE_COMMIT_BYTES,
  STORAGE_COMMITS,
  STORAGE_PROBE_PREFIX,
  storageReport,
} from '../../../domain/storage-probe/index.js';
import type { StorageReport } from '../../../domain/storage-probe/index.js';

/** Measures commit latencies in `directory`, which the probe owns. */
export type CommitProbe = (directory: string) => Promise<number[]>;

/**
 * Decision 059: a durable commit as the serving backend can time it without blocking its event
 * loop: 16 KiB appended, then `fdatasync`, both on libuv's pool. That is what a WAL commit with
 * `synchronous=FULL` costs the disk; `setup check-storage` times SQLite commits directly.
 */
export const fileCommitProbe: CommitProbe = async (directory) => {
  const samples: number[] = [];
  const file = await open(join(directory, 'probe.data'), 'wx', 0o600);
  try {
    const value = new Uint8Array(STORAGE_COMMIT_BYTES).fill(7);
    const started = performance.now();
    while (samples.length < STORAGE_COMMITS && performance.now() - started < STORAGE_BUDGET_MS) {
      const before = performance.now();
      await file.write(value, 0, value.byteLength, samples.length * value.byteLength);
      await file.datasync();
      samples.push(performance.now() - before);
    }
  } finally {
    await file.close();
  }
  return samples;
};

/**
 * Probes the data root in a private temporary directory, removed afterwards. Never refuses: a
 * probe that cannot run reports nothing (`undefined`), and the caller answers unmeasured.
 */
export async function probeDataRoot(dataRoot: string, probe: CommitProbe = fileCommitProbe) {
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(dataRoot, STORAGE_PROBE_PREFIX));
    return storageReport(await probe(directory)) satisfies StorageReport;
  } catch {
    return undefined;
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
