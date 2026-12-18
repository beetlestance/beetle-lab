import type { ArchiveLane } from '@beetle/contracts/stopped-archive';
import type { ClientResult } from '@beetle/contracts';
import type { RunnerAttemptIdentity, RunnerGateway } from './runner.js';
import type {
  Owned,
  SourceEnvelope,
  SourceChunkRequest,
  SourceChunk,
  StoppedDeliveryHistory,
} from '@beetle/contracts/output-source';

/** Extension of the installation-owned runner connection, never a second pool. */
export interface RunnerOutputClient {
  stoppedDeliveryHistory?(signal?: AbortSignal): Promise<ClientResult<StoppedDeliveryHistory>>;
  /** One bounded range of a held stopped extent (decision 073); only the chart worker's queue reads it. */
  stoppedArchiveRange?(
    request: { lane: ArchiveLane; offset: number; length: number },
    signal?: AbortSignal,
  ): Promise<ClientResult<Uint8Array>>;
  source(signal?: AbortSignal): Promise<ClientResult<Owned<SourceEnvelope>>>;
  /** Caller supplies the byte length from exactly one declared artifact in its
   * verified, matched envelope. This expectation is private, not a wire field.
   */
  sourceChunk(
    request: SourceChunkRequest,
    artifactBytes: number,
    signal?: AbortSignal,
  ): Promise<ClientResult<Owned<SourceChunk>>>;
}

/** Output facade shares the same installation connection and original-call owner. */
export interface RunnerOutputGateway extends RunnerGateway {
  output(identity: RunnerAttemptIdentity): RunnerOutputClient;
}
