import { captureExports } from './exports.js';
import { captureDeletions } from './deletions.js';
import { startOutputDeletionRuntime } from '../../application/output-deletion-runtime/index.js';
import { createHash } from 'node:crypto';
import { startExportRuntime } from '../../application/export-runtime/index.js';
import { transferMetadata } from './metadata.js';
import { OutputByteError } from '../../ports/output-bytes.js';
import { randomUUID } from 'node:crypto';
import type { OutputFileJob } from '../../ports/output-bytes.js';
import { createOutputTransfers } from '../../application/output-transfer/index.js';
import type { RunnerAttemptIdentity } from '../../ports/runner.js';
import type { OutputRuntime, OutputRuntimeOptions } from '../../ports/output-runtime.js';
import { OutputScheduler } from './scheduler.js';
import { openOutputFiles } from './roots.js';
import type { ExternalOutputStore, OutputFiles } from './roots.js';
import { requireValue } from './validation.js';
import { startChartQueue } from '../chart-worker/queue.js';
import { startLiveHistoryRecorder } from '../live-history-recorder.js';
import { join } from 'node:path';

function capabilities({ absences, observations, gateway }: OutputRuntimeOptions): void {
  requireValue(
    typeof absences?.read === 'function' &&
      typeof absences.adopt === 'function' &&
      typeof absences.finalize === 'function' &&
      typeof observations?.observe === 'function' &&
      typeof gateway?.output === 'function' &&
      typeof gateway.attempt === 'function',
  );
}
/** Capture installation inputs and bind externally owned methods before native awaits. */
function capture(options: OutputRuntimeOptions): OutputRuntimeOptions {
  const {
    dataRoot,
    chartJobs,
    liveHistory,
    outputs,
    finalizations,
    absences,
    observations,
    runs,
    gateway,
    freeSpaceReserveBytes,
    onFailure,
  } = options;
  const intervalMs = options.intervalMs ?? 250;
  requireValue(typeof dataRoot === 'string' && typeof onFailure === 'function');
  requireValue(Number.isSafeInteger(freeSpaceReserveBytes) && freeSpaceReserveBytes >= 0);
  requireValue(Number.isSafeInteger(intervalMs) && intervalMs >= 25 && intervalMs <= 60000);
  capabilities(options);
  const attempt = gateway.attempt.bind(gateway);
  return Object.freeze({
    dataRoot,
    ...(chartJobs
      ? {
          chartJobs: Object.freeze({
            claim: chartJobs.claim.bind(chartJobs),
            finish: chartJobs.finish.bind(chartJobs),
            recover: chartJobs.recover.bind(chartJobs),
          }),
        }
      : {}),
    ...(liveHistory
      ? {
          liveHistory: Object.freeze({
            store: Object.freeze({
              attempts: liveHistory.store.attempts.bind(liveHistory.store),
              record: liveHistory.store.record.bind(liveHistory.store),
              read: liveHistory.store.read.bind(liveHistory.store),
              sweep: liveHistory.store.sweep.bind(liveHistory.store),
            }),
            liveMetrics: liveHistory.liveMetrics,
          }),
        }
      : {}),
    freeSpaceReserveBytes,
    intervalMs,
    onFailure,
    ...captureExports(options),
    ...captureDeletions(options),
    outputs: Object.freeze({
      scan: outputs.scan.bind(outputs),
      load: outputs.load.bind(outputs),
      readSource: outputs.readSource.bind(outputs),
      adopt: outputs.adopt.bind(outputs),
      claimArtifact: outputs.claimArtifact.bind(outputs),
      recordProgress: outputs.recordProgress.bind(outputs),
      recordDamage: outputs.recordDamage.bind(outputs),
      beginPublication: outputs.beginPublication.bind(outputs),
      recordPublication: outputs.recordPublication.bind(outputs),
    }),
    finalizations: Object.freeze({ finalize: finalizations.finalize.bind(finalizations) }),
    absences: Object.freeze({
      read: absences.read.bind(absences),
      adopt: absences.adopt.bind(absences),
      finalize: absences.finalize.bind(absences),
    }),
    observations: Object.freeze({ observe: observations.observe.bind(observations) }),
    runs: Object.freeze({ getRun: runs.getRun.bind(runs) }),
    gateway: Object.freeze({
      output: gateway.output.bind(gateway),
      attempt: (identity: RunnerAttemptIdentity) => {
        const client = attempt(identity);
        requireValue(typeof client?.snapshot === 'function');
        return Object.freeze({ snapshot: client.snapshot.bind(client) });
      },
    }),
  });
}
export type { ExternalOutputStore } from './roots.js';
/** Installation-owned output namespace and bounded automatic publication loop.
 * Metadata, Run readers and the shared runner gateway remain externally owned.
 * `store` is the binding's external artefact store; absent, outputs stay in local files. */
export async function openOutputRuntime(
  options: OutputRuntimeOptions,
  store?: ExternalOutputStore,
): Promise<OutputRuntime> {
  const captured = capture(options);
  const files = await openOutputFiles(captured.dataRoot, store);
  let scheduler: OutputScheduler | undefined;
  try {
    const transfers = createOutputTransfers({
      metadata: transferMetadata(captured),
      gateway: captured.gateway,
      files,
      freeSpaceReserveBytes: captured.freeSpaceReserveBytes,
      newWriterId: randomUUID,
      digest: (value) => createHash('sha256').update(value).digest('hex'),
    });
    const owner = new OutputScheduler(captured, transfers, files);
    scheduler = owner;
    if (captured.exports)
      owner.own(
        startExportRuntime({
          ...captured.exports,
          transfers,
          intervalMs: captured.intervalMs ?? 250,
          onFailure: async (error) => {
            owner.failedChild(error);
          },
        }),
      );
    ownDeletions(captured, owner, files);
    if (captured.chartJobs)
      owner.own(
        startChartQueue({
          store: captured.chartJobs,
          output: captured.gateway.output,
          spool: join(captured.dataRoot, 'chart-work'),
          freeSpaceReserveBytes: captured.freeSpaceReserveBytes,
          onFailure: async (error) => {
            owner.failedChild(error);
          },
        }),
      );
    if (captured.liveHistory)
      owner.own(
        startLiveHistoryRecorder({
          ...captured.liveHistory,
          hash: (value) => createHash('sha256').update(value).digest('hex'),
        }),
      );
    const publishedBytes = readGuard(files, owner, store);
    owner.start();
    return Object.freeze({ publishedBytes, state: () => owner.state(), close: () => owner.close() });
  } catch (error) {
    try {
      if (scheduler) await scheduler.close();
      else await files.close();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Output startup cleanup failed', { cause: cleanup });
    }
    throw error;
  }
}

/**
 * Published reads for HTTP and metrics. While the external store is known unreachable a read is
 * refused before any request with `unavailable` (503 `storage_unavailable`), as decision 044 asks.
 */
function readGuard(files: OutputFiles, owner: OutputScheduler, store: ExternalOutputStore | undefined) {
  const read = files.read.bind(files);
  return Object.freeze({
    read: (...args: Parameters<typeof read>): OutputFileJob<void> => {
      if (owner.state().status !== 'running') throw new OutputByteError('closed');
      if (store?.health.state() === 'unreachable')
        return { result: Promise.reject(new OutputByteError('unavailable')), settled: Promise.resolve() };
      return read(...args);
    },
  });
}

function ownDeletions(captured: OutputRuntimeOptions, owner: OutputScheduler, files: OutputFiles): void {
  if (captured.deletions)
    owner.own(
      startOutputDeletionRuntime({
        metadata: captured.deletions,
        files,
        freeSpaceReserveBytes: captured.freeSpaceReserveBytes,
        intervalMs: captured.intervalMs ?? 250,
        onFailure: async (error) => {
          owner.failedChild(error);
        },
        ...(captured.fileOnlyDeletion ? { fileOnly: true as const } : {}),
        ...(captured.setAsideClearances ? { setAsideClearances: captured.setAsideClearances } : {}),
        ...(captured.settlement
          ? {
              settlement: {
                ...captured.settlement,
                digest: (value: string) => createHash('sha256').update(value).digest('hex'),
              },
            }
          : {}),
        ...(captured.reclaim ? { reclaim: { ...captured.reclaim, clock: () => Date.now() } } : {}),
        ...(captured.copyRelease
          ? {
              copyRelease: {
                ...captured.copyRelease,
                digest: (value: string) => createHash('sha256').update(value).digest('hex'),
              },
            }
          : {}),
        ...(captured.retirement
          ? {
              retirement: {
                ...captured.retirement,
                digest: (value: string) => createHash('sha256').update(value).digest('hex'),
              },
            }
          : {}),
      }),
    );
}
