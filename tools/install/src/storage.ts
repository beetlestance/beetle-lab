import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { ProvisionError } from '../types.js';
import { check } from './capture.js';

/**
 * Storage target for the data volume: the slowest durable commit at or under 100 ms.
 * A fresh metadata database needs 58 fsyncs inside its 5 s startup budget (about 86 ms
 * each), and a disk limited to 20 write IOPS measured p50 97 ms / p99 584 ms and failed
 * that start. Setup only warns: laptop and VM disks vary too much for a hard limit.
 */
export const STORAGE_P99_TARGET_MS = 100;
export const STORAGE_COMMITS = 30;
/** Bounds the probe inside setup's 30 s deadline; a disk that needs longer is reported slow. */
export const STORAGE_BUDGET_MS = 4000;

export interface StorageReport {
  readonly commits: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly targetMs: number;
  readonly slow: boolean;
}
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
    const value = new Uint8Array(16_384).fill(7);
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

const rank = (sorted: readonly number[], fraction: number): number =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))] ?? 0;
const round = (value: number): number => Math.round(value * 10) / 10;

/** Nearest-rank percentiles; a probe cut short by its budget is always slow. */
export function storageReport(samples: readonly number[]): StorageReport {
  const sorted = [...samples].sort((a, b) => a - b);
  const p99Ms = round(rank(sorted, 0.99));
  return {
    commits: sorted.length,
    p50Ms: round(rank(sorted, 0.5)),
    p99Ms,
    targetMs: STORAGE_P99_TARGET_MS,
    slow: sorted.length < STORAGE_COMMITS || p99Ms > STORAGE_P99_TARGET_MS,
  };
}

/** Fixed warning lines for standard error; empty when the volume meets the target. */
export function storageWarning(report: StorageReport): string {
  if (!report.slow) return '';
  return (
    `storage_slow p50=${report.p50Ms}ms p99=${report.p99Ms}ms commits=${report.commits}\n` +
    `The data volume is slower than the ${report.targetMs} ms target for durable writes. Beetle Lab may time out ` +
    'at startup or stall during runs. Use local SSD storage; see Troubleshooting, "Storage is slow".\n'
  );
}

/** Prefix of the probe's temporary directory; local setup removes one an interrupted probe left. */
export const STORAGE_PROBE_PREFIX = '.storage-probe-';
/** The only files the SQLite probe creates in its directory. */
export const STORAGE_PROBE_FILES: readonly string[] = [
  'probe.sqlite',
  'probe.sqlite-wal',
  'probe.sqlite-shm',
  'probe.sqlite-journal',
];

/** The one-line JSON result of every `check-storage` command. */
export function storageResult(report: StorageReport | undefined) {
  return report ? { status: 'storage_checked', ...report } : { status: 'storage_unmeasured' };
}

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
