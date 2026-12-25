import type { Budget, RetentionPolicy, SettingsScope } from '@beetle/contracts/api';
import type { SettingsData } from './intents.js';
import type { Leaves } from './limits.js';
import { rowLimit } from './limits.js';
import type { CapacityKey, NumericCopy, Unit } from './units.js';
import {
  budgetCopy,
  budgetOrder,
  capacityCopy,
  capacityOrder,
  ceilingCopy,
  displayUnit,
  fromUnit,
  poolCopy,
  poolOrder,
  rangeText,
  toUnit,
  units,
} from './units.js';

/** One unsaved change: a typed value, or "inherit instead" (scoped levels only). */
export type DraftValue = { kind: 'set'; text: string } | { kind: 'inherit' };
export type Draft = Readonly<Record<string, DraftValue>>;

/** What a row shows before any draft is applied. */
export interface RowFacts {
  id: string;
  label: string;
  help: string;
  unit?: Unit | undefined;
  text: string;
  /** "Set here", "Inherited from installation", "Installation only". */
  origin: string;
  setHere: boolean;
  canInherit: boolean;
  options?: readonly string[] | undefined;
  note?: string | undefined;
  /** The level an "Inherit instead" value comes from: the server's inherited source, else the only level above. */
  inheritsFrom?: string | undefined;
  /** The value this level would get without its own override, e.g. "0.5 GB" (scoped levels only). */
  inheritedValue?: string | undefined;
  /** Retention age rule that is on: offers "Turn off" (an explicit Off, not inheritance). */
  canTurnOff?: boolean | undefined;
}

type Parsed = { ok: true; value: unknown } | { ok: false; error: string };

const scopeName: Record<SettingsScope['kind'], string> = {
  installation: 'installation',
  organization: 'organization',
  workspace: 'workspace',
};

/** A leaf's inherited value already formatted for its row. */
type Inherited = { text: string; source: SettingsScope } | undefined;

function origin(data: SettingsData, source: SettingsScope, inherited?: Inherited) {
  const setHere = source.kind === data.scope.kind;
  // Without an inherited source: an organization inherits only from the installation; a workspace from either.
  const inheritsFrom = inherited
    ? scopeName[inherited.source.kind]
    : data.scope.kind === 'organization'
      ? 'installation'
      : undefined;
  return {
    origin: setHere ? 'Set here' : `Inherited from ${scopeName[source.kind]}`,
    setHere,
    inheritsFrom,
    inheritedValue: inherited?.text,
  };
}

function quantity(base: number, unit: Unit): string {
  const shown = displayUnit(base, unit);
  return `${toUnit(base, shown)} ${shown.label}`;
}

type NumericLeaf = SettingsData['effective']['runDefaults']['budget']['cpuMillis'];
function numeric(id: string, copy: NumericCopy, leaf: NumericLeaf, data: SettingsData): RowFacts {
  const scoped = data.scope.kind !== 'installation';
  const inherited = leaf.inherited && {
    text: quantity(leaf.inherited.value, copy.unit),
    source: leaf.inherited.source,
  };
  const where = origin(data, leaf.source, inherited);
  const unit = displayUnit(leaf.value, copy.unit);
  return { id, ...copy, unit, text: toUnit(leaf.value, unit), ...where, canInherit: scoped && where.setHere };
}

/** Decision 036: CPU and memory are computed per run, so only the other limits are rows. */
export const limitOrder = budgetOrder.filter((key) => key !== 'cpuMillis' && key !== 'memoryBytes');
export function budgetRows(data: SettingsData): RowFacts[] {
  const leaves = data.effective.runDefaults.budget;
  return limitOrder.map((key) => {
    const row = numeric(`budget.${key}`, budgetCopy[key], leaves[key], data);
    if (key !== 'timeoutMs') return row;
    // This row is a default, so say what the longest run is: the installation’s ceiling, its allowed maximum.
    const longest = quantity(leaves[key].allowedRange.maximum, units.minutes);
    return { ...row, help: `${row.help} No run here may take more than ${longest}.` };
  });
}

/** The organization's CPU and memory cap; it defaults to the installation's shared pool. */
export function capacityRows(data: SettingsData): RowFacts[] {
  const leaves = data.effective.capacity;
  if (data.scope.kind !== 'organization' || !leaves) return [];
  return capacityOrder.map((key) => ({
    ...numeric(`capacity.${key}`, capacityCopy[key], leaves[key], data),
    note: limitedNote(data, key, leaves[key].value, capacityCopy[key].unit),
  }));
}

/** A cap saved above a since-lowered pool counts as the pool; say so instead of losing it. */
function limitedNote(data: SettingsData, key: CapacityKey, effective: number, unit: Unit): string | undefined {
  const stored = 'overrides' in data ? data.overrides.capacity?.[key] : undefined;
  if (stored === undefined || stored <= effective) return undefined;
  return `Set to ${quantity(stored, unit)} here; the shared pool limits it for now.`;
}

export function profileRow(data: SettingsData): RowFacts {
  const leaf = data.effective.runDefaults.engineProfile;
  const where = origin(
    data,
    leaf.source,
    leaf.inherited && { text: leaf.inherited.value, source: leaf.inherited.source },
  );
  return {
    id: 'engineProfile',
    label: 'Engine for new runs',
    help: 'An installed engine profile. Choosing one does not install an image.',
    text: leaf.value,
    options: leaf.allowedValues,
    ...where,
    canInherit: data.scope.kind !== 'installation' && where.setHere,
  };
}

const otherRules = (policy: RetentionPolicy) =>
  policy.mode === 'enabled'
    ? [
        policy.completedRunCount ? `keeps at most ${policy.completedRunCount.toLocaleString()} finished runs` : '',
        policy.storageBytes ? `keeps at most ${bytesText(policy.storageBytes)} of results` : '',
      ].filter(Boolean)
    : [];

const ageText = (policy: RetentionPolicy) =>
  policy.mode === 'enabled' && policy.ageDays ? `${policy.ageDays.toLocaleString()} days` : 'Off';

export function retentionRow(data: SettingsData): RowFacts {
  const leaf = data.effective.retention;
  const where = origin(
    data,
    leaf.source,
    leaf.inherited && { text: ageText(leaf.inherited.value), source: leaf.inherited.source },
  );
  const policy = leaf.value;
  const rest = otherRules(policy);
  return {
    id: 'retention.ageDays',
    label: 'Remove finished runs older than',
    help: 'Off unless set. Pinned and unfinished runs are never removed, and nothing goes until you preview and apply.',
    unit: units.days,
    text: policy.mode === 'enabled' && policy.ageDays ? String(policy.ageDays) : 'Off',
    ...where,
    canTurnOff: policy.mode === 'enabled' && !!policy.ageDays,
    canInherit: data.scope.kind !== 'installation' && where.setHere,
    note: rest.length > 0 ? `This policy also ${rest.join(' and ')}.` : undefined,
  };
}

/** Decision 101: what the service applies while no number was chosen. */
export const auditDays = (values: { auditRetentionDays?: number }): number => values.auditRetentionDays ?? 7;

export function installationRows(data: Extract<SettingsData, { values: unknown }>) {
  const here = { origin: 'Set here', setHere: true, canInherit: false };
  const pool = poolOrder.map((key) => fixedRow(`pool.${key}`, poolCopy[key], data.values.pool[key], here));
  const ceilings = limitOrder.map((key) => ({
    ...fixedRow(`ceiling.${key}`, ceilingCopy[key], data.values.perRunCeilings[key], here),
    note: ceilingNote(data, key),
  }));
  const admin: RowFacts = {
    id: 'administratorName',
    label: 'Administrator name',
    help: 'Shown as “saved by” on revisions, settings changes and run notes.',
    text: data.values.administratorName ?? '',
    ...(data.values.administratorName ? here : { ...here, origin: 'Not set; shown as Administrator' }),
  };
  const audit: RowFacts = {
    id: 'auditRetentionDays',
    label: 'Keep audit entries for',
    help: 'Older entries of the audit list are removed for good, without a preview. Changed here only, never by a token.',
    unit: units.days,
    text: String(auditDays(data.values)),
    ...here,
    origin: data.values.auditRetentionDays === undefined ? 'Default' : here.origin,
  };
  return { pool, ceilings, admin, audit };
}

/** A ceiling saved above a lowered pool is kept; say what applies meanwhile. */
function ceilingNote(data: Extract<SettingsData, { values: unknown }>, key: keyof Budget): string | undefined {
  if (key !== 'cpuMillis' && key !== 'memoryBytes') return undefined;
  const stored = data.values.perRunCeilings[key];
  const pool = data.values.pool[key];
  if (stored <= pool) return undefined;
  const unit = ceilingCopy[key].unit;
  return `Set to ${quantity(stored, unit)} here; the shared pool limits it to ${quantity(pool, unit)} for now.`;
}

function fixedRow(
  id: string,
  copy: NumericCopy,
  base: number,
  here: Pick<RowFacts, 'origin' | 'setHere' | 'canInherit'>,
) {
  const unit = displayUnit(base, copy.unit);
  return { id, ...copy, unit, text: toUnit(base, unit), ...here };
}
function bytesText(base: number): string {
  const unit = displayUnit(base, units.gigabytes);
  return `${toUnit(base, unit)} ${unit.label}`;
}

function numericRange(data: SettingsData, id: string): [number, number] {
  const [group, key] = id.split('.') as [string, string];
  if (group === 'budget') {
    const range = data.effective.runDefaults.budget[key as keyof Budget].allowedRange;
    return [range.minimum, range.maximum];
  }
  if (group === 'capacity' && data.effective.capacity) {
    const range = data.effective.capacity[key as CapacityKey].allowedRange;
    return [range.minimum, range.maximum];
  }
  if (group === 'retention') return [1, 365_000];
  if (group === 'auditRetentionDays') return [7, 3650];
  return [key === 'freeSpaceReserveBytes' ? 0 : 1, Number.MAX_SAFE_INTEGER];
}

/**
 * Parses one draft value into its patch leaf, or a field error in the row's own words.
 * `leaves` are this draft's other parsed values, so raising a limit and a value together works.
 */
export function parseRow(data: SettingsData, row: RowFacts, value: DraftValue, leaves: Leaves = {}): Parsed {
  if (value.kind === 'inherit') return { ok: true, value: null };
  const text = value.text.trim();
  if (row.options) return row.options.includes(text) ? { ok: true, value: text } : { ok: false, error: 'Choose one.' };
  if (row.id === 'administratorName') return parseName(text);
  if (row.id === 'retention.ageDays') return parseRetentionDays(data, text);
  return parseNumber(data, row, text, leaves);
}

function parseNumber(data: SettingsData, row: RowFacts, text: string, leaves: Leaves): Parsed {
  const unit = row.unit!;
  const limit = rowLimit(data, row.id, leaves);
  const [minimum, ownMaximum] = numericRange(data, row.id);
  const maximum = limit?.maximum ?? ownMaximum;
  const base = fromUnit(text, unit);
  if (base === undefined || base < minimum || base > maximum)
    return { ok: false, error: rangeText(minimum, maximum, unit, limit?.source) };
  return { ok: true, value: base };
}

function parseRetentionDays(data: SettingsData, text: string): Parsed {
  const current = data.effective.retention.value;
  const rest =
    current.mode === 'enabled'
      ? {
          ...(current.completedRunCount ? { completedRunCount: current.completedRunCount } : {}),
          ...(current.storageBytes ? { storageBytes: current.storageBytes } : {}),
        }
      : {};
  if (text === '' || text.toLowerCase() === 'off')
    return { ok: true, value: Object.keys(rest).length > 0 ? { mode: 'enabled', ...rest } : { mode: 'manual' } };
  const days = fromUnit(text, units.days);
  if (days === undefined || days < 1 || days > 365_000)
    return { ok: false, error: 'Must be from 1 to 365000 days, or Off.' };
  return { ok: true, value: { mode: 'enabled', ...rest, ageDays: days } };
}

function parseName(text: string): Parsed {
  return text.length > 0 && text.length <= 128 && !/\p{Cc}/u.test(text)
    ? { ok: true, value: text }
    : { ok: false, error: 'Enter a name of 1 to 128 characters.' };
}
