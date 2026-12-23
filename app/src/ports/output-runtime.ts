import type { OutputSettlementMetadata } from './output-settlement-metadata.js';
import type { RunnerSettlementGateway } from './runner-settlement.js';
import type { ExportArtifacts, ExportExecutionStore } from './exports.js';
import type { RunnerExportGateway } from './export-runner.js';
import type { OutputBinding } from '../domain/output-owner/index.js';
import type { OutputByteStore } from './output-bytes.js';
import type { OutputArtifactStore, OutputDamageStore } from './output-artifacts.js';
import type { OutputFinalizations } from './output-finalization.js';
import type { OutputAbsenceStore, RunnerOutputAbsenceGateway } from './output-absence.js';
import type { DispatchStore } from './dispatch.js';
import type { RunnerAttemptClient, RunnerAttemptIdentity } from './runner.js';
import type { RunReader } from './runs.js';
import type { RunnerRetirementGateway } from './runner-retirement.js';
import type { SetAsideClearanceFeed } from './runs.js';
import type { OutputDeletionMetadata } from './output-deletion-metadata.js';
import type { ChartJobStore } from './chart-jobs.js';
import type { LiveHistoryStore } from './live-history.js';
import type { RunnerLiveMetricGateway } from './run-live-metrics.js';

export interface OutputRuntimeState {
  readonly status: 'running' | 'failed' | 'closed';
  readonly active: number;
  readonly problem:
    'transport' | 'source_unavailable' | 'store_unavailable' | 'operation_failure' | 'failure_notification' | null;
}
export interface OutputRuntime {
  /** Present on the concrete installed runtime; read-only and shares its native owner. */
  readonly publishedBytes?: Pick<OutputByteStore<OutputBinding>, 'read'>;
  state(): OutputRuntimeState;
  /** Fence scheduling/transfers synchronously; drain originals before namespace release. */
  close(): Promise<void>;
}
export interface OutputRuntimeOptions {
  readonly deletions?: Pick<
    OutputDeletionMetadata,
    'scan' | 'getFile' | 'recordPlan' | 'recordAbsence' | 'reserveControl'
  >;
  readonly fileOnlyDeletion?: true;
  readonly settlement?: {
    readonly metadata: Pick<
      OutputDeletionMetadata,
      'scanSettlements' | 'reserveControl' | 'retirementRequest' | 'cleanupAck'
    >;
    readonly store: OutputSettlementMetadata;
    readonly gateway: RunnerSettlementGateway;
  };
  /** Backend-owned deletion intents for retired workspaces (decision 034); requires settlement. */
  readonly reclaim?: { readonly metadata: Pick<OutputDeletionMetadata, 'reclaimRetired'> };
  /** Releases the agent copy of finalised performance attempts (decision 057); requires retirement. */
  readonly copyRelease?: {
    readonly metadata: Pick<OutputDeletionMetadata, 'scanCopyReleases' | 'copyReleaseRequest' | 'recordCopyRelease'>;
    readonly gateway: RunnerRetirementGateway;
  };
  readonly retirement?: {
    readonly metadata: Pick<
      OutputDeletionMetadata,
      'scanRetirements' | 'reserveControl' | 'retirementRequest' | 'recordCleanupAck'
    >;
    readonly gateway: RunnerRetirementGateway;
  };
  /** Decision 064: committed set-aside clearances; the deletion lanes forget their skips. */
  readonly setAsideClearances?: SetAsideClearanceFeed;
  readonly exports?: {
    readonly executions: ExportExecutionStore;
    readonly outputs: ExportArtifacts;
    readonly gateway: Pick<RunnerExportGateway, 'exportAttempt' | 'output'>;
  };
  /** The stopped-run chart worker's queue (decision 065); absent, stopped holds are never fetched. */
  readonly chartJobs?: ChartJobStore;
  /** The interim history of runs that are still going (decision 076); absent, none is kept. */
  readonly liveHistory?: {
    readonly store: LiveHistoryStore;
    readonly liveMetrics: RunnerLiveMetricGateway['liveMetrics'];
  };
  readonly dataRoot: string;
  readonly outputs: OutputArtifactStore & OutputDamageStore;
  readonly finalizations: OutputFinalizations;
  readonly absences: OutputAbsenceStore;
  readonly observations: Pick<DispatchStore, 'observe'>;
  readonly runs: Pick<RunReader, 'getRun'>;
  /** Shares the installation gateway; this owner cannot close or execute through it. */
  readonly gateway: Pick<RunnerOutputAbsenceGateway, 'output'> & {
    attempt(identity: RunnerAttemptIdentity): Pick<RunnerAttemptClient, 'snapshot'>;
  };
  readonly freeSpaceReserveBytes: number;
  /** Once on fatal failure; must never await this runtime's close. */
  readonly onFailure: (error: unknown) => Promise<void>;
  /** Default250; safe integer25..60000 milliseconds. */
  readonly intervalMs?: number;
}
