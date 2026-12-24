import type { ExportProfilePin } from './exports.js';
import type {
  Ack,
  AckReceipt,
  AttemptSnapshot,
  Cancellation,
  Capabilities,
  ClientResult,
  EventBatch,
  Offer,
} from '@beetle/contracts';
import type { RunProfilePin } from './runs.js';

/** Private installation file shape; bootstrap alone resolves tokenFile. */
export interface AgentConnectionConfiguration {
  readonly version: 1;
  readonly origin: string;
  readonly tokenFile: string;
  readonly expectedInstallationId: string;
  readonly profiles: readonly RunProfilePin[];
  readonly exportProfiles?: readonly ExportProfilePin[];
  readonly storageAllocationBytes: number;
  readonly freeSpaceReserveBytes: number;
}

/** Captured private file intake; token is never an API value. */
export interface LoadedAgentConfiguration {
  readonly configuration: AgentConnectionConfiguration;
  readonly token: string;
}

/** Immutable expected remote identity, taken from the persisted original attempt. */
export interface RunnerAttemptIdentity {
  /** Durable physical journal binding, carried only in private transport headers. */
  readonly journalAuthority: string;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly attemptId: string;
  readonly generation: number;
  readonly intentDigest: string;
}

/** Schema and expected identity checks precede a successful result. No retries.
 * Calls settle only after their original native I/O settles, including on abort.
 */
export interface RunnerAttemptClient {
  offer(body: Offer, signal?: AbortSignal): Promise<ClientResult<AttemptSnapshot>>;
  cancelOriginal(body: Offer, signal?: AbortSignal): Promise<ClientResult<AttemptSnapshot>>;
  snapshot(signal?: AbortSignal): Promise<ClientResult<AttemptSnapshot>>;
  cancel(body: Cancellation, signal?: AbortSignal): Promise<ClientResult<AttemptSnapshot>>;
  events(after: number, signal?: AbortSignal): Promise<ClientResult<EventBatch>>;
  ack(body: Ack, signal?: AbortSignal): Promise<ClientResult<AckReceipt>>;
  /**
   * Remote agents only: sends the inputs the agent does not hold, for a few seconds at most. `ready` lets the offer
   * follow; `later` means call again. An input that cannot be read is `ready`: the run then fails as on one host.
   */
  supplyInputs?(body: Offer, signal?: AbortSignal): Promise<'ready' | 'later'>;
  /** Decision 088: the stored secrets of an offer, held in memory by the agent while it prepares the run. */
  supplySecrets?(body: Offer, signal?: AbortSignal): Promise<SecretDelivery>;
}
/** `refused`: the agent will not take them, nor be told they are missing. */
export type SecretDelivery = 'ready' | 'later' | 'refused';
export type RunnerInput = Offer['inputs'][number];
/** Published inputs for remote agents, wherever this installation keeps them. */
export interface RunnerInputSource {
  /** One of the installation's few transfers at a time, or null while all are taken. */
  enter(): (() => void) | null;
  /** The whole input. One in transfer is kept for the turns that follow, so a slow link reads it from the store once. */
  read(
    scope: Pick<RunnerAttemptIdentity, 'organizationId' | 'workspaceId'>,
    input: RunnerInput,
    signal?: AbortSignal,
  ): Promise<Uint8Array | 'busy' | 'unreadable'>;
  /** Whether the attempt's transfer waits after a cut piece. */
  waiting(attemptId: string): boolean;
  /** Holds the attempt's transfer back: 1 s, then twice as long each time in a row, 8 s at most. */
  hold(attemptId: string): void;
  /** A piece arrived, or nothing is left to send. */
  resume(attemptId: string): void;
}

/** One installation-owned connection shares bounded original-call credits. */
export interface RunnerGateway {
  capabilities(signal?: AbortSignal): Promise<ClientResult<Capabilities>>;
  attempt(identity: RunnerAttemptIdentity): RunnerAttemptClient;
  close(): Promise<void>;
}
