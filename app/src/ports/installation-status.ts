import type { PoolUsage, RunQueueStatus, SlotUsage } from '@beetle/contracts/api';
import type { CapacityPolicyStatus } from '@beetle/contracts';
import type { RunKey } from './runs.js';
import type { MetadataUpgradePath } from '../domain/upgrade-checks/index.js';

export interface EngineVersionFact {
  readonly profileId: string;
  readonly id: string;
  readonly version: string;
  readonly imageDigest: string;
  readonly configVersion: number;
}
/** Last agent facts from one validated capabilities frame plus the backend disk sample. */
export interface AgentFacts {
  /** Oldest source time of the accepted sample (agent sample start or backend read start). */
  readonly observedAtMs: number;
  /** Raw Docker daemon/VM totals; null when the agent did not publish them. */
  readonly daemon: { readonly cpuMillis: number; readonly memoryBytes: number } | null;
  /** Daemon-host use the agent read from the kernel; absent when it did not publish it. */
  readonly hostUsage?: { readonly cpuUsedMillis: number | null; readonly memoryAvailableBytes: number };
  /** Daemon totals minus the agent's control reserve and headroom; informational, never admission. */
  readonly poolLimit?: { readonly cpuMillis: number; readonly memoryBytes: number };
  /** The agent's live CPU/memory pool policy from the same frame; absent from agents that predate it. */
  readonly capacityPolicy?: CapacityPolicyStatus;
  /** The frame's journal authority; a live pool request is bound to it, never to a guess. */
  readonly journalAuthority?: string;
  readonly stagingFreeBytes: number;
  readonly backendDisk: { readonly totalBytes: number; readonly availableBytes: number };
  /** Image digests the agent reported for the configured pins in that frame. */
  readonly imageDigests: readonly string[];
  readonly engines?: readonly EngineVersionFact[];
  /** Per pinned engine image, exports included: the digests that name its content on any host (remote-agents.md). */
  readonly releaseDigests?: Readonly<Record<string, readonly string[]>>;
}
/** One finished capacity sample. Unreachable means no HTTP reply; unavailable means refused or invalid facts. */
export type AgentSampleOutcome =
  | { readonly kind: 'ready'; readonly checkedAtMs: number; readonly facts: AgentFacts }
  | { readonly kind: 'unreachable' | 'unavailable'; readonly checkedAtMs: number };
export interface AgentStatusRecorder {
  record(outcome: AgentSampleOutcome): void;
}
/** Process-local, in-memory view: restarts begin with no sample, which reads as unknown. */
export interface AgentStatusView {
  readonly last: AgentSampleOutcome | null;
  readonly lastFacts: AgentFacts | null;
  readonly engines: readonly {
    readonly profileId: string;
    readonly imageDigest: string;
    readonly id?: string;
    readonly configVersion?: number;
  }[];
}

/** Backend dispatch accounting: charged runs/exports and the effective pool mirror. */
export interface PoolUsageFacts {
  readonly pool: PoolUsage;
  readonly storage: { readonly chargedBytes: number; readonly allocationBytes: number; readonly reserveBytes: number };
}
export type RunQueueFacts = Omit<RunQueueStatus, 'generatedAt' | 'scope'>;
/** Counts that keep an upgrade from draining (docs/system/contracts/upgrade.md). */
export interface UnfinishedWorkFacts {
  readonly runs: number;
  readonly exports: number;
  readonly uploads: number;
  readonly removals: number;
}
/** Rolling metadata operation time (storage-latency.ts); null percentiles before any sample. */
export interface StorageLatencyFacts {
  readonly samples: number;
  readonly p50Ms: number | null;
  readonly p99Ms: number | null;
  readonly maxMs: number | null;
}
export interface StoreStatusFacts {
  readonly artefacts: 'reachable' | 'unreachable';
  readonly checkedAtMs: number | null;
}
/** One `statfs` of the backend's own data root (decision 053). */
export interface DataRootFacts {
  readonly totalBytes: number;
  readonly availableBytes: number;
}
/** Decision 071 with decision 067: the path the upgrade's metadata step would take. */
export interface MetadataUpgradeFacts {
  readonly path: MetadataUpgradePath;
}
export interface InstallationStatusReader {
  poolUsage(): Promise<PoolUsageFacts>;
  /** In-memory diagnostics; never a worker round trip. Absent readers report no latency. */
  storageLatency?(): StorageLatencyFacts;
  /** A file operation outside the metadata database past its bound (decision 042); absent reports none. */
  storageStall?(): 'storage_stalled' | null;
  /** The bound external artefact store's last probe or job outcome (decision 044); absent while local. */
  storeStatus?(): StoreStatusFacts;
  /** The backend's own fresh data-root sample (decision 053), null while unknown; absent without a monitor. */
  dataRoot?(): DataRootFacts | null;
  /** The data-root tier that refuses work (decision 053); null while above both or unknown. */
  storageLow?(): 'reserve' | 'floor' | null;
  runQueue(key: RunKey): Promise<RunQueueFacts>;
  unfinishedWork(): Promise<UnfinishedWorkFacts>;
  /** Decision 071: how the upgrade's metadata step would run under this store; absent reports unknown. */
  metadataUpgradePath?(): Promise<MetadataUpgradeFacts>;
}
export type { PoolUsage, RunQueueStatus, SlotUsage };
