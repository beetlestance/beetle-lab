import { encodeJson } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { InstallationStatus, RunQueueStatus } from '@beetle/contracts/api';
import type {
  AgentFacts,
  AgentStatusView,
  DataRootFacts,
  InstallationStatusReader,
  PoolUsageFacts,
} from '../../ports/installation-status.js';
import type { RunKey } from '../../ports/runs.js';
import { requireRule } from '../../domain/namespaces/index.js';
export { AgentStatusBoard } from './board.js';

import { AGENT_STALE_AFTER_MS } from './freshness.js';
import { runtimePoolPolicy } from '../runtime-pool/policy.js';
export { AGENT_STALE_AFTER_MS } from './freshness.js';
type Quantity = InstallationStatus['host']['cpuCores'];
type AgentState = InstallationStatus['agent']['state'];
const unknown: Quantity = Object.freeze({ status: 'unknown', value: null });
const notMeasured: Quantity = Object.freeze({ status: 'not_measured', value: null });
const measured = (value: number): Quantity => ({ status: 'measured', value });
const iso = (value: number | undefined): string | null => (value === undefined ? null : new Date(value).toISOString());

function agentState(view: AgentStatusView | null, now: number): { state: AgentState; facts: AgentFacts | null } {
  if (view === null) return { state: 'disabled', facts: null };
  const last = view.last;
  if (last === null) return { state: 'unknown', facts: null };
  if (last.kind !== 'ready') return { state: last.kind, facts: null };
  const age = now - last.facts.observedAtMs;
  if (age < 0 || age > AGENT_STALE_AFTER_MS) return { state: 'stale', facts: null };
  return { state: 'ready', facts: last.facts };
}
function host(facts: AgentFacts | null): InstallationStatus['host'] {
  const daemon = facts?.daemon;
  const absent = facts === null ? unknown : notMeasured;
  return {
    source: 'docker-daemon',
    cpuCores: daemon ? measured(Math.floor(daemon.cpuMillis / 1000)) : absent,
    memoryTotalBytes: daemon ? measured(daemon.memoryBytes) : absent,
    ...hostUse(facts),
  };
}
/** What the daemon could hold; unmeasured leaves the installed pool as the only limit. */
function poolLimit(facts: AgentFacts | null): NonNullable<InstallationStatus['pool']['limit']> {
  const limit = facts?.daemon ? facts.poolLimit : undefined;
  const absent = facts === null ? unknown : notMeasured;
  return limit
    ? { cpuMillis: measured(limit.cpuMillis), memoryBytes: measured(limit.memoryBytes) }
    : { cpuMillis: absent, memoryBytes: absent };
}
/** Use is measured only beside measured totals and never exceeds them. */
function hostUse(facts: AgentFacts | null): Pick<InstallationStatus['host'], 'cpuUsedMillis' | 'memoryAvailableBytes'> {
  const absent = facts === null ? unknown : notMeasured;
  const daemon = facts?.daemon;
  const usage = daemon ? facts.hostUsage : undefined;
  if (!daemon || !usage) return { cpuUsedMillis: absent, memoryAvailableBytes: absent };
  const cpu = usage.cpuUsedMillis;
  return {
    cpuUsedMillis: cpu !== null && cpu <= daemon.cpuMillis ? measured(cpu) : notMeasured,
    memoryAvailableBytes:
      usage.memoryAvailableBytes <= daemon.memoryBytes ? measured(usage.memoryAvailableBytes) : notMeasured,
  };
}
/** Decision 053: the backend's own sample first, so its space is known without an agent. */
function backendSpace(reader: InstallationStatusReader, facts: AgentFacts | null): DataRootFacts | null {
  return reader.dataRoot?.() ?? facts?.backendDisk ?? null;
}
function disk(facts: AgentFacts | null, usage: PoolUsageFacts, own: DataRootFacts | null): InstallationStatus['disk'] {
  return {
    backendFreeBytes: own ? measured(own.availableBytes) : unknown,
    backendTotalBytes: own ? measured(own.totalBytes) : unknown,
    stagingFreeBytes: facts ? measured(facts.stagingFreeBytes) : unknown,
    freeSpaceReserveBytes: usage.storage.reserveBytes,
    storageAllocationBytes: usage.storage.allocationBytes,
    storageChargedBytes: usage.storage.chargedBytes,
  };
}
/** Diagnostics only; the snapshot carries no operation names or payloads. */
function storageLatency(reader: InstallationStatusReader): Pick<InstallationStatus, 'storageLatency'> {
  const latency = reader.storageLatency?.();
  if (!latency) return {};
  const { samples, p50Ms, p99Ms, maxMs } = latency;
  return { storageLatency: { metadata: { samples, p50Ms, p99Ms, maxMs } } };
}
/** Present only while new work is refused for a storage stall; the reason is fixed. */
function storageStall(reader: InstallationStatusReader): Pick<InstallationStatus, 'storageStall'> {
  return reader.storageStall?.() ? { storageStall: 'storage_stalled' } : {};
}
/** Present only while the data root is in a tier that refuses work (decision 053). */
function storageLow(reader: InstallationStatusReader): Pick<InstallationStatus, 'storageLow'> {
  const level = reader.storageLow?.();
  return level ? { storageLow: level } : {};
}
/** Present only with an external artefact store; local installations report nothing new. */
function storeStatus(reader: InstallationStatusReader): Pick<InstallationStatus, 'storeStatus'> {
  const status = reader.storeStatus?.();
  return status
    ? { storeStatus: { artefacts: status.artefacts, checkedAt: iso(status.checkedAtMs ?? undefined) } }
    : {};
}
function checked<T>(name: 'InstallationStatus' | 'RunQueueStatus', value: unknown): T {
  const result = validateApi(name, JSON.parse(encodeJson(value, 65536)) as unknown);
  requireRule(result.ok);
  return result.value as T;
}

export interface InstallationStatusInput {
  readonly reader: InstallationStatusReader;
  /** Null when this backend has no agent runtime configured. */
  readonly agent: AgentStatusView | null;
  readonly nowMs: number;
}
/** Combines in-memory agent facts with backend dispatch accounting; never contacts the agent. */
export async function getInstallationStatus(input: InstallationStatusInput): Promise<InstallationStatus> {
  const usage = await input.reader.poolUsage();
  const { state, facts } = agentState(input.agent, input.nowMs);
  const engines = (input.agent?.engines ?? []).map((pin) => ({
    profileId: pin.profileId,
    imageDigest: pin.imageDigest,
    ...engineVersion(pin, facts),
    image: facts?.imageDigests.includes(pin.imageDigest) ? ('verified_at_agent_start' as const) : ('unknown' as const),
  }));
  return checked('InstallationStatus', {
    scope: { kind: 'installation' },
    generatedAt: new Date(input.nowMs).toISOString(),
    agent: {
      state,
      lastSeenAt: iso(input.agent?.lastFacts?.observedAtMs),
      checkedAt: iso(input.agent?.last?.checkedAtMs),
    },
    host: host(facts),
    disk: disk(facts, usage, backendSpace(input.reader, facts)),
    engines,
    pool: {
      ...usage.pool,
      limit: poolLimit(facts),
      ...(facts?.capacityPolicy ? { policy: runtimePoolPolicy(facts.capacityPolicy) } : {}),
    },
    ...storageLatency(input.reader),
    ...storageStall(input.reader),
    ...storageLow(input.reader),
    ...storeStatus(input.reader),
  });
}
/** Scoped queue view: names only same-workspace holders; other workspaces are a count. */
export async function getRunQueue(
  key: RunKey,
  reader: InstallationStatusReader,
  nowMs: number,
): Promise<RunQueueStatus> {
  const facts = await reader.runQueue(key);
  requireRule(facts.runId === key.id.toLowerCase(), 'not_found');
  const scope = {
    kind: 'workspace',
    organizationId: key.scope.organizationId.toLowerCase(),
    workspaceId: key.scope.workspaceId.toLowerCase(),
  };
  return checked('RunQueueStatus', { scope, generatedAt: new Date(nowMs).toISOString(), ...facts });
}

/** Advisory metadata only; an image digest alone cannot select another installed profile. */
function engineVersion(
  pin: AgentStatusView['engines'][number],
  facts: AgentFacts | null,
): { engine?: NonNullable<InstallationStatus['engines'][number]['engine']> } {
  if (!facts?.imageDigests.includes(pin.imageDigest)) return {};
  const matching =
    facts.engines?.filter(
      (engine) =>
        engine.profileId === pin.profileId &&
        engine.id === pin.id &&
        engine.configVersion === pin.configVersion &&
        engine.imageDigest === pin.imageDigest,
    ) ?? [];
  if (matching.length !== 1) return {};
  const { id, version, configVersion } = matching[0]!;
  const checked = validateApi('EngineVersion', { id, version, configVersion });
  return checked.ok ? { engine: checked.value } : {};
}
export { getUpgradeStatus } from './upgrade.js';
export { engineCatalogue, PLANNED_ENGINES } from './engines.js';
export { installationCapacity } from './capacity.js';
export type { UpgradeControls, UpgradeFacts } from './upgrade.js';
