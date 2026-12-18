import { encodeJson } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { UpgradeStatus } from '@beetle/contracts/api';
import type { AgentStatusView, InstallationStatusReader } from '../../ports/installation-status.js';
import { requireRule } from '../../domain/namespaces/index.js';
import { AGENT_STALE_AFTER_MS } from './freshness.js';
import { metadataCheck, spaceCheck } from '../../domain/upgrade-checks/index.js';

/** What the composition knows about this backend. */
export interface UpgradeFacts {
  /** The bundle's release name, or null when the build carries none. */
  readonly release: string | null;
  /** The oldest release this bundle upgrades from in one step (decision 043), or null when the build carries none. */
  readonly floor: string | null;
  readonly metadataSchema: number;
}
/** The upgrade gate: the host fence, an app drain and app activation. */
export interface UpgradeControls {
  phase(): UpgradeStatus['phase'];
  /** The host fence's operation, else the drain's, else null. */
  operationId(): string | null;
  /** The host tool's record of the last operation, else null. */
  host(): UpgradeStatus['host'];
  startDrain(): Promise<void>;
  cancelDrain(): Promise<void>;
  activate(operationId: string): Promise<void>;
}
export interface UpgradeStatusInput {
  readonly reader: InstallationStatusReader;
  readonly agent: AgentStatusView | null;
  readonly facts: UpgradeFacts;
  readonly gate: Pick<UpgradeControls, 'phase' | 'operationId' | 'host'>;
  readonly nowMs: number;
}

function freeBytes(input: UpgradeStatusInput): UpgradeStatus['backup']['freeBytes'] {
  const own = input.reader.dataRoot?.();
  if (own) return { status: 'measured', value: own.availableBytes };
  const now = input.nowMs;
  const last = input.agent?.last;
  if (!last || last.kind !== 'ready') return { status: 'unknown', value: null };
  const age = now - last.facts.observedAtMs;
  if (age < 0 || age > AGENT_STALE_AFTER_MS) return { status: 'unknown', value: null };
  return { status: 'measured', value: last.facts.backendDisk.availableBytes };
}

/** The metadata store's answer; a store that fails to answer leaves the check unknown. */
async function metadataPath(reader: InstallationStatusReader) {
  if (!reader.metadataUpgradePath) return null;
  try {
    return (await reader.metadataUpgradePath()).path;
  } catch {
    return null;
  }
}

/**
 * Upgrade view for Settings › Installation › Upgrade. It reports what this backend can
 * know: its release, the gate phase, the work that keeps it from draining and the pre-checks
 * of decision 071 (free space for the safe copy, the metadata step's path). Host-side
 * phases and steps stay with `setup upgrade status`.
 */
export async function getUpgradeStatus(input: UpgradeStatusInput): Promise<UpgradeStatus> {
  const [work, usage, path] = await Promise.all([
    input.reader.unfinishedWork(),
    input.reader.poolUsage(),
    metadataPath(input.reader),
  ]);
  const free = freeBytes(input);
  const atLeastBytes = usage.storage.chargedBytes;
  const value = {
    scope: { kind: 'installation' },
    generatedAt: new Date(input.nowMs).toISOString(),
    release: { name: input.facts.release, metadataSchema: input.facts.metadataSchema },
    releases: { floor: input.facts.floor },
    phase: input.gate.phase(),
    operationId: input.gate.operationId(),
    unfinished: work,
    backup: { atLeastBytes, freeBytes: free },
    // Decision 071: the checks the upgrade would otherwise fail on, before anything stops.
    preChecks: { space: spaceCheck(atLeastBytes, free.value), metadata: metadataCheck(path) },
    host: input.gate.host(),
  };
  const result = validateApi('UpgradeStatus', JSON.parse(encodeJson(value, 8192)) as unknown);
  requireRule(result.ok);
  return result.value;
}
