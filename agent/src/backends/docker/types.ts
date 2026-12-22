import { failure } from '../../engine-provider/types.js';
import type { Failure, Operation } from '../../engine-provider/types.js';
export { failure };
export type {
  CleanupEvidence,
  Failure,
  FailureReason,
  MutationResult,
  Observation,
  Operation,
  Result,
} from '../../engine-provider/types.js';
export type { EngineStatus as InspectEvidence } from '../../engine-provider/types.js';

export interface DockerRequest extends Operation {
  readonly method: 'GET' | 'POST' | 'DELETE';
  readonly path: string;
  readonly body?: unknown;
}
export type DockerReply =
  { readonly ok: true; readonly status: number; readonly body: unknown } | (Failure & { readonly dispatched: boolean });
export interface DockerTransport {
  request(input: DockerRequest): Promise<DockerReply>;
}
export interface EntryPoint {
  readonly executable: string;
  readonly arguments: readonly string[];
}
export interface EffectiveImage {
  readonly imageDigest: string;
  readonly environment: readonly string[];
  readonly defaultRuntime: string;
}
export interface InstallationProfile {
  readonly installationId: string;
  readonly imageDigest: string;
  readonly effectiveImage: EffectiveImage;
  readonly entrypoint: EntryPoint;
  readonly user: string;
  readonly stagingRoot: string;
  readonly network: { readonly profile: 'none' | 'target-egress'; readonly name: string };
  readonly tmpfsBytes: number;
  /** Trusted image-install opt-in: the engine publishes live frames. Never derived from an Offer or browser config. */
  readonly liveMetricMailbox?: boolean;
  /** Trusted image-install opt-in: the engine reports over HTTP and mounts nothing from staging (decision 074). */
  readonly report?: boolean;
  readonly maximumBudget: Readonly<Record<'cpuMillis' | 'memoryBytes' | 'pids' | 'timeoutMs' | 'outputBytes', number>>;
}
/**
 * Where the agent's staging root lives when it is a named-volume mount (decision 037):
 * the local volume and the root's path inside it. Observed from the agent's own mount.
 */
export interface StagingVolume {
  readonly name: string;
  readonly subpath: string;
}
/** Private trusted staging output: directories must match <stagingRoot>/<runtime name>/{input,output,secrets}. */
export interface StagedRoots {
  readonly input: string;
  readonly output: string;
  readonly secrets?: string;
  /** Present when staging is a volume: engine folders mount as volume subpaths, not binds. */
  readonly volume?: StagingVolume;
}
/** Where a reporting engine finds the agent, and the one-time credential it registers with. */
export interface ReportBinding {
  readonly url: string;
  readonly launch: string;
}
export interface ExportBinding {
  readonly purpose: 'standalone_export';
  readonly assignmentDigest: string;
}
export interface PrepareInput {
  readonly offer: unknown;
  readonly assignment?: ExportBinding;
  readonly report?: ReportBinding;
  readonly manifest: unknown;
  readonly profile: InstallationProfile;
  readonly generation: number;
  readonly staged: StagedRoots;
  readonly requireHardOutputQuota?: boolean;
}
export interface DockerBindMount {
  readonly Type: 'bind';
  readonly Source: string;
  readonly Target: string;
  readonly ReadOnly: boolean;
  readonly BindOptions: {
    readonly Propagation: 'rprivate';
    readonly NonRecursive: false;
    readonly CreateMountpoint: false;
    readonly ReadOnlyNonRecursive: false;
    readonly ReadOnlyForceRecursive: boolean;
  };
}
/** A disk-backed volume the daemon names and removes with the container (a reporting engine's scratch). */
export interface DockerScratchMount {
  readonly Type: 'volume';
  readonly Target: '/beetle/input' | '/beetle/output' | '/beetle/secrets';
  readonly ReadOnly: false;
}
/** An engine staging folder mounted from the installation data volume (decision 037). */
export interface DockerStagingVolumeMount {
  readonly Type: 'volume';
  readonly Source: string;
  readonly Target: '/beetle/input' | '/beetle/output' | '/beetle/secrets';
  readonly ReadOnly: boolean;
  readonly VolumeOptions: { readonly NoCopy: true; readonly Subpath: string };
}
export type DockerMount = DockerBindMount | DockerScratchMount | DockerStagingVolumeMount;
export interface CreateSpec {
  readonly Image: string;
  readonly User: string;
  readonly Entrypoint: readonly string[];
  readonly Cmd: readonly string[];
  readonly Env: readonly string[];
  readonly Healthcheck: { readonly Test: readonly ['NONE'] };
  readonly StopSignal: 'SIGTERM';
  readonly Labels: Readonly<Record<string, string>>;
  readonly WorkingDir: '/beetle/input';
  readonly NetworkDisabled: boolean;
  readonly HostConfig: {
    readonly NanoCpus: number;
    readonly Memory: number;
    readonly MemorySwap: number;
    readonly PidsLimit: number;
    readonly ReadonlyRootfs: true;
    readonly Privileged: false;
    readonly Runtime: string;
    readonly OomKillDisable: false;
    readonly Init: false;
    readonly ShmSize: number;
    readonly CapDrop: readonly ['ALL'];
    readonly CapAdd: readonly ('SETUID' | 'SETGID')[];
    readonly SecurityOpt: readonly ['no-new-privileges:true'];
    readonly PidMode: '';
    readonly IpcMode: 'private';
    readonly UTSMode: '';
    readonly CgroupnsMode: 'private';
    readonly UsernsMode: '';
    readonly GroupAdd: readonly [];
    readonly DeviceCgroupRules: readonly [];
    readonly Links: readonly [];
    readonly ExtraHosts: readonly [];
    readonly Dns: readonly [];
    readonly DnsOptions: readonly [];
    readonly DnsSearch: readonly [];
    readonly Sysctls: Readonly<Record<string, never>>;
    readonly StorageOpt: Readonly<Record<string, never>>;
    readonly ReadonlyPaths: readonly string[];
    readonly MaskedPaths: readonly string[];
    readonly PublishAllPorts: false;
    readonly PortBindings: Readonly<Record<string, never>>;
    readonly Devices: readonly [];
    readonly DeviceRequests: readonly [];
    readonly Binds: readonly [];
    readonly VolumesFrom: readonly [];
    readonly NetworkMode: string;
    readonly RestartPolicy: { readonly Name: 'no'; readonly MaximumRetryCount: 0 };
    readonly AutoRemove: false;
    readonly Mounts: readonly DockerMount[];
    readonly Tmpfs: Readonly<Record<string, string>>;
    readonly LogConfig: { readonly Type: 'none'; readonly Config: Readonly<Record<string, string>> };
  };
}
