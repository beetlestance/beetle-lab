import type {
  CancelRunRequest,
  CreateRunRequest,
  RetryRunRequest,
  SetRunNoteRequest,
  Run,
  RunPage,
  RunPinReceipt,
  RunPinRequest,
  RunListQuery,
  RunEngine,
  WorkspaceScope,
} from '@beetle/contracts/api';
import type { InstalledIdentity } from '@beetle/contracts';

export interface CreateRunOperation {
  kind: 'createRun';
  id: string;
  attemptId: string;
  requestedAt: string;
  request: CreateRunRequest;
}
export type RunCommand = CreateRunOperation & { intentDigest: string };
/**
 * A new Run from the source Run's recorded inputs (decision 050). `retryOf` is the route's Run;
 * `id`, `attemptId` and `requestedAt` are fresh allocations outside the replayed intent.
 */
export interface RetryRunOperation {
  kind: 'retryRun';
  id: string;
  attemptId: string;
  requestedAt: string;
  retryOf: string;
  request: RetryRunRequest;
}
export type RetryRunCommand = RetryRunOperation & { intentDigest: string };
/** The same receipt-first transaction as RunStore; the source Run is read, never written. */
export interface RunRetryStore {
  retry(command: RetryRunCommand): Promise<Run>;
}
/** Monotonic scoped intent; no physical stop or release is inferred from acceptance. */
export interface CancelRunOperation {
  kind: 'cancelRun';
  id: string;
  request: CancelRunRequest;
}
export type CancelRunCommand = CancelRunOperation & { intentDigest: string };
export interface RunCancellationStore {
  cancel(command: CancelRunCommand): Promise<Run>;
}
/** Replaces the run's optional note when `expectedNoteVersion` is current; lifecycle stays untouched. */
export interface SetRunNoteOperation {
  kind: 'setRunNote';
  updatedAt: string;
  id: string;
  request: SetRunNoteRequest;
}
export type SetRunNoteCommand = SetRunNoteOperation & { intentDigest: string };
export interface RunNoteStore {
  setNote(command: SetRunNoteCommand): Promise<Run>;
}
/** Durable pin state change; wall time is outside the replayed intent. */
export interface RunPinOperation {
  kind: 'pinRun' | 'unpinRun';
  id: string;
  requestedAt: string;
  request: RunPinRequest;
}
export type RunPinCommand = RunPinOperation & { intentDigest: string };
export interface RunPinStore {
  pin(command: RunPinCommand): Promise<RunPinReceipt>;
}
export interface RunKey {
  scope: WorkspaceScope;
  id: string;
}
export type RunList = RunListQuery & { scope: WorkspaceScope };

/** One receipt-first worker transaction owns scoped revision/settings/profile pins,
 * run + attempt + immutable Offer/outbox inserts, queue bound and original response.
 * Request digest excludes allocation IDs/time. No agent/network effects in SQL.
 * Exact replay returns original queued response even after current state changes.
 */
export interface RunStore {
  execute(command: RunCommand): Promise<Run>;
}
export interface RunReader {
  getRun(key: RunKey): Promise<Run>;
  listRuns(query: RunList): Promise<RunPage>;
}
/** Every run metadata port the composition serves from one metadata worker. */
export type RunMetadata = RunStore & RunReader & RunCancellationStore & RunNoteStore & RunPinStore & RunRetryStore;

/** Trusted installation identities, separate from browser-controlled enqueue fields. */
export interface RunProfilePin {
  engine: RunEngine;
  installedIdentity: InstalledIdentity;
  requiredCapabilities: readonly string[];
}
export interface RunConfiguration {
  profiles: readonly RunProfilePin[];
  pendingLimit: number;
}
