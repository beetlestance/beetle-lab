import { encodeCanonicalJson, validate } from '@beetle/contracts';
import { createHash } from 'node:crypto';
import type { CapacityObservation } from '@beetle/contracts';
import { MAX_CONCURRENT_RUNS } from '../admission/index.js';
import type { PoolConfiguration, Resources } from '../admission/index.js';
import type { Catalog } from '../catalog/index.js';
import type { PublishedObservation } from '../observation/index.js';
import { AgentHttpError } from '../transport/index.js';

export function capacityPolicyDigest(configuration: PoolConfiguration, catalog: Catalog): string {
  const text = encodeCanonicalJson(
    { configuration, installedIdentities: catalog.engines.map((engine) => engine.installedIdentity) },
    131072,
  );
  return createHash('sha256').update(`beetle-lab.capacity-policy.v1\n${text}`).digest('hex');
}
export function capacityObservation(
  input: {
    frame: PublishedObservation;
    configuration: PoolConfiguration;
    pool: Resources;
    installationId: string;
    policyDigest: string;
  },
  now: number,
): CapacityObservation {
  const { frame, configuration, pool } = input;
  const raw = frame.observation;
  const expiresAtMs = Math.min(frame.expiresAtMs, frame.sampleStartedAtMs + configuration.observationTtlMs);
  const guards = sourceGuards(frame, expiresAtMs, now);
  const value = {
    installationId: input.installationId,
    daemonId: raw.daemonId,
    policyDigest: input.policyDigest,
    clock: 'local-shared-wall',
    source: raw.source,
    sampleStartedAtMs: frame.sampleStartedAtMs,
    observedAtMs: raw.observedAt,
    expiresAtMs,
    observationTtlMs: configuration.observationTtlMs,
    pool,
    perRunStagingBytes: Math.min(pool.stagingBytes, configuration.perRun.stagingBytes),
    // What admission enforces (decision 063), so the backend does not offer runs that would only wait.
    maxConcurrent: Math.min(configuration.maxConcurrent, MAX_CONCURRENT_RUNS),
    provenance: { ...raw.capacityProvenance },
    diskSource: raw.diskSource,
    freeStagingDiskBytes: raw.freeDiskBytes,
    ...daemonCapacity(raw, configuration),
    physicalPidCapacity: raw.physicalPidCapacity,
    runtimeControls: raw.controls.filter((control) => ['cpu', 'memory', 'pids'].includes(control)),
    guards: { source: guards.source, observedAtMs: guards.observedAt, controls: [...guards.controls] },
    requiredSensors: [...configuration.requiredSensors],
    ...(raw.idle
      ? { idle: { source: raw.idle.source, observedAtMs: raw.idle.observedAt, value: raw.idle.value } }
      : {}),
    ...(raw.thermal
      ? { thermal: { source: raw.thermal.source, observedAtMs: raw.thermal.observedAt, celsius: raw.thermal.celsius } }
      : {}),
    ...(configuration.thermal
      ? {
          thermalPolicy: {
            source: configuration.thermal.source,
            configuredAtMs: configuration.thermal.configuredAt,
            maximumCelsius: configuration.thermal.maximumCelsius,
          },
        }
      : {}),
  };
  const checked = validate('CapacityObservation', value);
  if (!checked.ok) unavailable();
  return checked.value;
}
/** Additive 1.0 fields, only when Docker info measured both totals: the totals, the pool they could hold, host use. */
function daemonCapacity(raw: PublishedObservation['observation'], configuration: PoolConfiguration) {
  const measured =
    raw.capacityProvenance.cpuMillis === 'docker-info' && raw.capacityProvenance.memoryBytes === 'docker-info';
  if (!measured) return {};
  const usage = raw.status === 'known' ? raw.hostUsage : undefined;
  const room = (name: 'cpuMillis' | 'memoryBytes') =>
    Math.max(0, raw.capacity[name] - configuration.controlReserve[name] - configuration.headroom[name]);
  return {
    daemonCapacity: { cpuMillis: raw.capacity.cpuMillis, memoryBytes: raw.capacity.memoryBytes },
    poolLimit: { cpuMillis: room('cpuMillis'), memoryBytes: room('memoryBytes') },
    ...(usage ? { hostUsage: { ...usage } } : {}),
  };
}
function sourceGuards(frame: PublishedObservation, expiresAtMs: number, now: number) {
  const raw = frame.observation;
  if (
    !Number.isSafeInteger(now) ||
    now < frame.sampleStartedAtMs ||
    now >= expiresAtMs ||
    raw.observedAt < frame.sampleStartedAtMs ||
    raw.observedAt > now ||
    !raw.guards ||
    raw.guards.observedAt < frame.sampleStartedAtMs ||
    raw.guards.observedAt > now
  )
    unavailable();
  return raw.guards;
}
function unavailable(): never {
  throw new AgentHttpError(503, 'budget_unavailable', 'transport');
}
