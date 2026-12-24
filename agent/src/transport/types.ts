import type { RunSecrets } from '../run-secrets/index.js';
import type { HistoryRead } from '../supervisor/index.js';
import type { HealthSensors } from './storage-health.js';
import type { StorageSettlement } from '../storage-settlement/index.js';
import type { RetirementPipeline } from '../retirement-pipeline/index.js';
import type { Scope } from '../admission/index.js';
import type { LiveMetricRead } from '../live-metrics/index.js';
import type { Operation } from '../backends/docker/index.js';
import type {
  AttemptSnapshot,
  Capabilities,
  CapacityPolicyChange,
  CapacityPolicyReply,
  ProtocolError,
} from '@beetle/contracts';
import type { InstallationController } from '../installation/index.js';
import type { Journal } from '../journal/index.js';
import type { JournalOutputAbsence } from '../journal/index.js';
import type { ReceivedInputs } from '../received-inputs/index.js';
import type { OutputSourceReader } from '../output-transfer/index.js';

export interface AgentHttpOptions {
  readonly health?: () => 'ready' | 'closing' | 'unavailable';
  /** A lasting reason the agent cannot offer capacity; `/healthz` reports it as unavailable. */
  readonly capabilityGap?: () => string | null;
  /** Idle and thermal readings `/healthz` shows; diagnostics only. */
  readonly sensors?: HealthSensors;
  readonly settlement?: Pick<StorageSettlement, 'settle'>;
  /** Explicit trusted pipeline; raw receipt rows cannot service this route. */
  readonly cleanup?: Pick<RetirementPipeline, 'tick'>;
  /** Trusted mounted installation credential, never returned to the browser or engine. */
  readonly credential: string;
  /** Immutable UUID of the exclusively opened journal, bound before serving. */
  readonly journalAuthority: string;
  readonly installation: Pick<
    InstallationController,
    'enqueue' | 'enqueueExport' | 'cancel' | 'cancelOriginal' | 'cancelExportOriginal'
  >;
  /** `storageLatency` feeds `/healthz` (diagnostics only); without it the p99 reads null. */
  readonly journal: Pick<Journal, 'get' | 'readEvents' | 'acknowledge'> & Partial<Pick<Journal, 'storageLatency'>>;
  /** Source adapter is explicit; absent service returns a scoped unavailable error. */
  readonly liveHistory?: (key: Scope, operation: Operation) => Promise<HistoryRead>;
  readonly liveMetrics?: (key: Scope, operation: Operation) => Promise<LiveMetricRead>;
  readonly outputs?: OutputSourceReader;
  /** Read-only durable closure capability; transport cannot create absence authority. */
  readonly absences?: Pick<JournalOutputAbsence, 'readOutputAbsence'> &
    Partial<Pick<Journal, 'readStoppedHistoryClosure'>>;
  /** Read-only access to the immutable delivery and checkpoint transaction. */
  readonly deliveries?: Pick<Journal, 'readStoppedDeliveryClosure'>;
  capabilities(): Promise<Capabilities>;
  /** Advisory admission waits added to offered attempt snapshots; absent adds none. */
  readonly admissionWaits?: { annotate(snapshot: AttemptSnapshot): AttemptSnapshot };
  /** Remote agents only: takes the inputs the backend sends ahead of an offer (decision 078). */
  readonly receivedInputs?: ReceivedInputs;
  /** Decision 088: where the secrets sent for an attempt are held. */
  readonly runSecrets?: RunSecrets;
  /** Live CPU/memory pool request; absent (reconcile or tests) replies 503. */
  readonly capacityPolicy?: (change: CapacityPolicyChange) => Promise<CapacityPolicyReply>;
}
export interface HttpScope {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly generation: number;
  readonly attemptId?: string;
}
export class AgentHttpError extends Error {
  constructor(
    readonly status: number,
    readonly reason: ProtocolError['reason'],
    readonly retry: ProtocolError['retry'] = 'never',
  ) {
    super('Agent request rejected');
  }
}
export const HTTP_LIMITS = Object.freeze({
  bytes: 1_048_576,
  operations: 32,
  sourceOperations: 2,
  sockets: 64,
  requestMs: 30_000,
  headers: 128,
  headerBytes: 16_384,
});
