import { encodeJson, validatePrimitive } from '@beetle/contracts';
import type { Capabilities } from '@beetle/contracts';
import { addResources, effectivePool } from '../admission/index.js';
import type { CapacityPolicyStatus, PoolConfiguration } from '../admission/index.js';
import type { AgentRuntimeOptions } from './types.js';
import type { Catalog } from '../catalog/index.js';
import type { PublishedObservation } from '../observation/index.js';
import { AgentHttpError } from '../transport/index.js';
import { capacityObservation, capacityPolicyDigest } from './capacity-observation.js';

/** Settings refuses a pool below this: no installed profile would accept a run that small. */
function smallestRun({ profiles }: PoolConfiguration): { cpuMillis: number; memoryBytes: number } {
  return {
    cpuMillis: Math.max(...profiles.map(({ minimum }) => minimum.cpuMillis)),
    memoryBytes: Math.max(...profiles.map(({ minimum }) => minimum.memoryBytes)),
  };
}
/** Which release an image is, for matching a remote host's own copy (remote-agents.md). */
const reported = (digests: readonly string[] | undefined) =>
  digests?.length ? { releaseDigests: [...digests] } : undefined;

/** Decision 088: only engines on this Docker daemon are given the secrets the backend stores. */
const storedSecrets = (installed: Pick<AgentRuntimeOptions, 'engineProvider'>) =>
  (installed.engineProvider?.provider ?? 'docker') === 'docker' ? ['stored-secrets'] : [];

/** One informational frame; only the full publisher/journal can authorize admission. */
export class CapabilityView {
  private policyDigest: { configuration: PoolConfiguration; digest: string } | undefined;
  private readonly journalAuthority: string;
  private readonly current: () => PoolConfiguration;
  constructor(
    private readonly options: {
      /** The installed policy, or a reader of the live adopted policy (capacity-policy.ts). */
      configuration: PoolConfiguration | (() => PoolConfiguration);
      policy?: () => CapacityPolicyStatus;
      installed: { readonly catalog: Catalog } & Pick<AgentRuntimeOptions, 'releaseDigests' | 'engineProvider'>;
      journalAuthority: string;
      published(): PublishedObservation | null;
      wallNow?: () => number;
    },
  ) {
    const id = options.journalAuthority;
    if (typeof id !== 'string' || id.length !== 36 || id !== id.toLowerCase() || !validatePrimitive('uuid', id).ok) {
      throw new AgentHttpError(503, 'authority_mismatch');
    }
    this.journalAuthority = id;
    const source = options.configuration;
    if (typeof source === 'function') this.current = source;
    else {
      const fixed = JSON.parse(encodeJson(source, 65536)) as PoolConfiguration;
      this.current = () => fixed;
    }
    this.digest(this.current());
  }
  /** Recomputed only when the adopted configuration object changes. */
  private digest(configuration: PoolConfiguration): string {
    if (this.policyDigest?.configuration !== configuration)
      this.policyDigest = {
        configuration,
        digest: capacityPolicyDigest(configuration, this.options.installed.catalog),
      };
    return this.policyDigest.digest;
  }
  async capabilities(): Promise<Capabilities> {
    const frame = this.options.published();
    if (!frame) throw new AgentHttpError(503, 'budget_unavailable', 'transport');
    const latest = frame.observation;
    if (latest.status !== 'known' || !latest.guards) throw new AgentHttpError(503, 'budget_unavailable', 'transport');
    const configuration = this.current();
    const policyDigest = this.digest(configuration);
    const { catalog, releaseDigests } = this.options.installed;
    const policy = this.options.policy?.();
    const overhead = addResources(configuration.controlReserve, configuration.headroom);
    const pool = effectivePool(configuration.pool, latest.capacity, overhead);
    const limit = configuration.perRun;
    const capacity = {
      cpuMillis: Math.min(pool.cpuMillis, limit.cpuMillis),
      memoryBytes: Math.min(pool.memoryBytes, limit.memoryBytes),
      pids: Math.min(pool.pids, limit.pids),
      outputBytes: Math.min(pool.outputBytes, limit.outputBytes),
      timeoutMs: configuration.maxTimeoutMs,
    };
    if (Object.values(capacity).some((value) => value < 1))
      throw new AgentHttpError(503, 'budget_unavailable', 'transport');
    return {
      protocolVersion: '1.0',
      protocolVersions: ['1.0'],
      journalAuthority: this.journalAuthority,
      capacity,
      observation: capacityObservation(
        { frame, configuration, pool, installationId: catalog.engines[0]!.profile.installationId, policyDigest },
        (this.options.wallNow ?? Date.now)(),
      ),
      supportedControls: [
        ...latest.controls.filter((control): control is 'cpu' | 'memory' | 'pids' =>
          ['cpu', 'memory', 'pids'].includes(control),
        ),
        ...latest.guards.controls,
      ],
      engines: catalog.engines.map((engine) => ({
        id: engine.manifest.engineId,
        version: engine.manifest.engineVersion,
        imageDigest: engine.profile.imageDigest,
        configVersion: engine.configVersion,
        installedIdentity: engine.installedIdentity,
        capabilities: [...engine.manifest.capabilities, ...storedSecrets(this.options.installed)],
        ...reported(releaseDigests?.(engine.profile.imageDigest)),
      })),
      ...(policy ? { capacityPolicy: { ...policy, smallestRun: smallestRun(configuration) } } : {}),
    };
  }
}
/** The view the agent's server answers from; the policy and the last observation are read at each request. */
export function runtimeCapabilityView(
  installed: AgentRuntimeOptions,
  journalAuthority: string,
  policy: { configuration(): PoolConfiguration; status(): CapacityPolicyStatus },
  published: () => PublishedObservation | null,
): CapabilityView {
  return new CapabilityView({
    configuration: () => policy.configuration(),
    policy: () => policy.status(),
    installed,
    journalAuthority,
    published,
  });
}
