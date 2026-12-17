import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { ProvisionError } from '../types.js';
import { check } from './capture.js';
import {
  STORAGE_BUDGET_MS,
  STORAGE_COMMIT_BYTES,
  STORAGE_COMMITS,
  STORAGE_PROBE_PREFIX,
  storageReport,
} from '../../../app/src/domain/storage-probe/index.js';
import type { StorageReport } from '../../../app/src/domain/storage-probe/index.js';
/** The report and its constants are shared with the backend storage check (decision 059). */
export {
  STORAGE_BUDGET_MS,
  STORAGE_COMMITS,
  STORAGE_P99_TARGET_MS,
  STORAGE_PROBE_PREFIX,
  storageReport,
  storageResult,
} from '../../../app/src/domain/storage-probe/index.js';
export type { StorageReport } from '../../../app/src/domain/storage-probe/index.js';

interface Operation {
  readonly signal: AbortSignal;
  readonly deadline: number;
}
/** Measures commit latencies in `directory`, which the probe owns and leaves empty. */
export type CommitProbe = (directory: string, operation: Operation) => Promise<number[]>;

/** `synchronous=FULL` WAL commits of 16 KiB, as the Journal and metadata workers write. */
export const sqliteCommitProbe: CommitProbe = async (directory, operation) => {
  const path = join(directory, 'probe.sqlite');
  const samples: number[] = [];
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;CREATE TABLE probe(value BLOB)');
    const insert = db.prepare('INSERT INTO probe VALUES (?)');
    const value = new Uint8Array(STORAGE_COMMIT_BYTES).fill(7);
    const started = performance.now();
    while (samples.length < STORAGE_COMMITS && performance.now() - started < STORAGE_BUDGET_MS) {
      check(operation);
      const before = performance.now();
      insert.run(value);
      samples.push(performance.now() - before);
    }
  } finally {
    db.close();
  }
  return samples;
};

/** Fixed warning lines for standard error; empty when the volume meets the target. */
export function storageWarning(report: StorageReport): string {
  if (!report.slow) return '';
  return (
    `storage_slow p50=${report.p50Ms}ms p99=${report.p99Ms}ms commits=${report.commits}\n` +
    `The data volume is slower than the ${report.targetMs} ms target for durable writes. Beetle Lab may time out ` +
    'at startup or stall during runs. Use local SSD storage; see Troubleshooting, "Storage is slow".\n'
  );
}

/** The only files the SQLite probe creates in its directory. */
export const STORAGE_PROBE_FILES: readonly string[] = [
  'probe.sqlite',
  'probe.sqlite-wal',
  'probe.sqlite-shm',
  'probe.sqlite-journal',
];

/**
 * Probes the data volume in a private temporary directory under `parent`, removed afterwards.
 * Never refuses: only cancellation and the deadline end the operation.
 */
export async function checkStorage(input: {
  parent: string;
  operation: Operation;
  probe?: CommitProbe;
  write?: (text: string) => void;
}): Promise<StorageReport | undefined> {
  const { parent, operation } = input;
  const write = input.write ?? ((text: string) => process.stderr.write(text));
  check(operation);
  let directory: string | undefined;
  try {
    await mkdir(parent, { mode: 0o700, recursive: true });
    directory = await mkdtemp(join(parent, STORAGE_PROBE_PREFIX));
    const report = storageReport(await (input.probe ?? sqliteCommitProbe)(directory, operation));
    const warning = storageWarning(report);
    if (warning) write(warning);
    return report;
  } catch (error) {
    check(operation);
    if (error instanceof ProvisionError) throw error;
    write('storage_unmeasured\n');
    return undefined;
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
