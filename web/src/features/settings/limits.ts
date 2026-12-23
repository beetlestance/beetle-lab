import type { Budget, PoolCapacity } from '@beetle/contracts/api';
import { routes } from '../../app/routes.js';
import type { SettingsData } from './intents.js';

/**
 * Where a row's maximum comes from and where to raise it. The service resolves every
 * level's budget maximum to the installation's per-run ceiling, and keeps each pooled
 * ceiling at or below the shared pool (app/src/domain/settings).
 */
export interface RowLimit {
  maximum: number;
  /** "the installation’s most memory per run" */
  source: string;
  raise: { label: string; href: string };
}

const ceilingNames: Record<keyof Budget, string> = {
  timeoutMs: 'longest run any level may set',
  memoryBytes: 'most memory per run',
  cpuMillis: 'most CPU per run',
  pids: 'most processes per run',
  outputBytes: 'most output per run',
};
const poolNames: Partial<Record<keyof Budget & keyof PoolCapacity, string>> = {
  memoryBytes: 'memory',
  cpuMillis: 'CPU',
  pids: 'processes',
  outputBytes: 'output',
};

/** The installation's Shared capacity view, at the row that sets this limit. */
function capacityLink(rowId: string, label: string) {
  return { label, href: `${routes.settings}?view=capacity#${settingAnchor(rowId)}` };
}
export function settingAnchor(rowId: string): string {
  return `setting-${rowId.replace('.', '-')}`;
}

/** Numeric leaves already parsed from this draft, by row id; they win over saved values. */
export type Leaves = Readonly<Record<string, unknown>>;
const drafted = (leaves: Leaves, id: string, saved: number) =>
  typeof leaves[id] === 'number' ? (leaves[id] as number) : saved;

/** A run default stays within the per-run ceiling and, for CPU and memory, the pool. */
function budgetLimit(data: SettingsData, key: keyof Budget, leaves: Leaves): RowLimit {
  const source = `the installation’s ${ceilingNames[key]}`;
  if (!('values' in data)) {
    const maximum = data.effective.runDefaults.budget[key].allowedRange.maximum;
    return { maximum, source, raise: capacityLink(`ceiling.${key}`, 'Raise it in Installation settings.') };
  }
  const ceiling = drafted(leaves, `ceiling.${key}`, data.values.perRunCeilings[key]);
  const maximum =
    key === 'cpuMillis' || key === 'memoryBytes'
      ? Math.min(ceiling, drafted(leaves, `pool.${key}`, data.values.pool[key]))
      : ceiling;
  return { maximum, source, raise: capacityLink(`ceiling.${key}`, 'Raise it in Shared capacity.') };
}

export function rowLimit(data: SettingsData, rowId: string, leaves: Leaves = {}): RowLimit | undefined {
  const [group, key] = rowId.split('.') as [string, keyof Budget];
  if (group === 'budget' && key in ceilingNames) return budgetLimit(data, key, leaves);
  if (group === 'capacity') return capacityLimit(data, key);
  const pool = poolNames[key as keyof typeof poolNames];
  if (group === 'ceiling' && pool && 'values' in data) {
    const maximum = drafted(leaves, `pool.${key}`, data.values.pool[key as keyof PoolCapacity]);
    return {
      maximum,
      source: `the shared pool’s ${pool}`,
      raise: capacityLink(`pool.${key}`, 'Raise it in Shared capacity.'),
    };
  }
  return undefined;
}

/** An organization's capacity is capped by the installation's shared pool (decision 036). */
function capacityLimit(data: SettingsData, key: string): RowLimit | undefined {
  if (!data.effective.capacity || (key !== 'cpuMillis' && key !== 'memoryBytes')) return undefined;
  const maximum = data.effective.capacity[key].allowedRange.maximum;
  const raise = capacityLink(`pool.${key}`, 'Raise it in Shared capacity.');
  return { maximum, source: `the shared pool’s ${poolNames[key]!}`, raise };
}
