import { constants } from 'node:fs';
import { mkdir, open, readdir, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { STOPPED_RANGE_BYTES, captureStoppedHold } from '@beetle/contracts/stopped-archive';
import type { HeldStoppedHold } from '@beetle/contracts/stopped-archive';
import type { ChartJobReason, ChartJobResult, ChartJobStore, ClaimedChartJob } from '../../ports/chart-jobs.js';
import type { RunnerOutputClient } from '../../ports/output-source.js';
import type { RunnerAttemptIdentity } from '../../ports/runner.js';
import { JOB_DEADLINE_MS, JOB_FILE, RESULT_FILE } from './protocol.js';
import type { WorkerResult } from './protocol.js';

export interface ChartQueueOptions {
  readonly store: ChartJobStore;
  readonly output: (identity: RunnerAttemptIdentity) => Pick<RunnerOutputClient, 'stoppedArchiveRange'>;
  /** `<data root>/chart-work`, shared with the worker container. */
  readonly spool: string;
  readonly freeSpaceReserveBytes: number;
  readonly intervalMs?: number;
  readonly onFailure: (error: unknown) => Promise<void>;
}
class Refused extends Error {
  constructor(
    readonly reason: ChartJobReason,
    detail = '',
  ) {
    super(`Chart job ${reason} ${detail}`.trim());
  }
}
const FETCH_DEADLINE_MS = 120_000;
const identityOf = ({ binding }: ClaimedChartJob): RunnerAttemptIdentity => ({
  organizationId: binding.key.attempt.organizationId,
  workspaceId: binding.key.attempt.workspaceId,
  attemptId: binding.key.attempt.attemptId,
  generation: binding.key.attempt.generation,
  intentDigest: binding.key.attempt.intentDigest,
  journalAuthority: binding.journalAuthority,
});
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

async function fetchExtent(
  options: ChartQueueOptions,
  job: ClaimedChartJob,
  hold: HeldStoppedHold,
  directory: string,
  signal: AbortSignal,
): Promise<void> {
  const client = options.output(identityOf(job));
  if (!client.stoppedArchiveRange) throw new Refused('missing');
  const until = Date.now() + FETCH_DEADLINE_MS;
  for (const file of hold.files) {
    const handle = await open(
      join(directory, file.lane),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      0o600,
    );
    try {
      for (let offset = 0; offset < file.bytes;) {
        if (signal.aborted) throw new Refused('interrupted');
        // One job at a time: a slow agent may not hold the queue.
        if (Date.now() > until) throw new Refused('timeout');
        const length = Math.min(STOPPED_RANGE_BYTES, file.bytes - offset);
        const reply = await client.stoppedArchiveRange({ lane: file.lane, offset, length }, signal);
        if (!reply.ok) throw new Refused('missing', JSON.stringify(reply.error).slice(-150));
        await handle.write(reply.value, 0, length, offset);
        offset += length;
      }
    } finally {
      await handle.close();
    }
  }
}

async function requireRoom(options: ChartQueueOptions, hold: HeldStoppedHold): Promise<void> {
  const bytes = hold.files.reduce((sum, file) => sum + file.bytes, 0);
  const space = await statfs(options.spool);
  if (space.bavail * space.bsize - bytes < options.freeSpaceReserveBytes) throw new Refused('limit');
}

async function awaitResult(directory: string, signal: AbortSignal): Promise<WorkerResult> {
  const until = Date.now() + JOB_DEADLINE_MS + 30_000;
  while (!signal.aborted && Date.now() < until) {
    const text = await open(join(directory, RESULT_FILE), constants.O_RDONLY)
      .then(async (handle) => {
        try {
          return await handle.readFile('utf8');
        } finally {
          await handle.close();
        }
      })
      .catch(() => undefined);
    if (text !== undefined) return JSON.parse(text) as WorkerResult;
    await sleep(250, signal);
  }
  return { ok: false, reason: signal.aborted ? 'interrupted' : 'timeout' };
}

/** Fetch the extents into the spool, hand them to the worker, wait for its one result. */
async function process(options: ChartQueueOptions, job: ClaimedChartJob, signal: AbortSignal): Promise<ChartJobResult> {
  const hold = captureStoppedHold(JSON.parse(job.hold) as unknown);
  if (hold.status !== 'held') return { ok: false, reason: 'missing' };
  const directory = join(options.spool, job.binding.key.attempt.attemptId);
  try {
    await requireRoom(options, hold);
    await mkdir(directory, { mode: 0o700 });
    await fetchExtent(options, job, hold, directory, signal);
    // The job file lands last and whole: the worker starts only on a complete spool.
    await writeFile(join(directory, `${JOB_FILE}.tmp`), job.hold, { mode: 0o600 });
    await rename(join(directory, `${JOB_FILE}.tmp`), join(directory, JOB_FILE));
    return await awaitResult(directory, signal);
  } catch (error) {
    const reason = error instanceof Refused ? error.reason : 'missing';
    const detail = error instanceof Error ? error.message.slice(-200) : 'unknown';
    console.error(JSON.stringify({ component: 'backend', event: 'chart_job_failed', reason, detail }));
    return { ok: false, reason };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * The chart worker's queue (decision 065): one job at a time, the oldest first. The store holds
 * the durable state; this loop only moves one job's files and records its one outcome.
 */
export function startChartQueue(options: ChartQueueOptions): { close(): Promise<void> } {
  const abort = new AbortController();
  const turn = async (): Promise<boolean> => {
    const job = await options.store.claim(Date.now());
    if (!job) return false;
    const result = await process(options, job, abort.signal);
    // A job cut short by shutdown stays running for the next start to record as interrupted.
    if (abort.signal.aborted) return false;
    await options.store.finish(job.binding.key.attempt.attemptId, Date.now(), result);
    return true;
  };
  const start = async () => {
    await mkdir(options.spool, { recursive: true, mode: 0o700 });
    for (const name of await readdir(options.spool))
      if (!name.startsWith('.')) await rm(join(options.spool, name), { recursive: true, force: true });
    await options.store.recover(Date.now());
  };
  const loop = async () => {
    try {
      await start();
      while (!abort.signal.aborted) {
        if (!(await turn())) await sleep(options.intervalMs ?? 1000, abort.signal);
      }
    } catch (error) {
      if (!abort.signal.aborted) await options.onFailure(error);
    }
  };
  const running = loop();
  return {
    close: async () => {
      abort.abort();
      await running;
    },
  };
}
