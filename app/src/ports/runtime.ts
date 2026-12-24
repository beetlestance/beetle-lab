import type { RuntimeCeilings } from '../domain/settings/index.js';
import type { AgentConnectionConfiguration, RunnerGateway } from './runner.js';
import type { AgentStatusRecorder } from './installation-status.js';

/** Private combined capacity fact: absolute source expiry is never receipt time. */
export interface RuntimeObservation {
  readonly journalAuthority: string;
  /** Decision 088: this agent can be given the secrets Lab stores. */
  labSecrets?: boolean;
  ceilings: RuntimeCeilings;
  execution: { stagingBytes: number; perRunStagingBytes: number };
  observedAtMs: number;
  expiresAtMs: number;
  /** The daemon host, when Docker info measured it: recorded with each run claimed on this sample. */
  host?: {
    cpuMillis: number;
    memoryBytes: number;
    architecture?: string;
    operatingSystem?: string;
    dockerVersion?: string;
  };
}

/** One original sample at a time. Unknown does not authorize dispatch. */
export interface CapacitySource {
  sample(signal?: AbortSignal): Promise<RuntimeObservation | null>;
  close(): Promise<void>;
}

/** Canonical existing backend data path, never an HTTP-supplied location. */
export interface CapacitySourceOptions {
  readonly dataRoot: string;
  readonly configuration: AgentConnectionConfiguration;
  readonly gateway: RunnerGateway;
  /** Optional informational sink; it never affects the lease or dispatch authority. */
  readonly status?: AgentStatusRecorder;
}
