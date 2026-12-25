import type { Budget, InstallationPatch, RetentionPolicy, ScopedOverridePatch } from '@beetle/contracts/api';
import type { SettingsData } from './intents.js';
import type { Draft, RowFacts } from './model.js';
import type { RowLimit } from './limits.js';
import { rowLimit } from './limits.js';
import { budgetRows, capacityRows, installationRows, parseRow, profileRow, retentionRow } from './model.js';

export type Installation = Extract<SettingsData, { values: unknown }>;

/** Every editable row for a settings record, keyed by row id. */
export function allRows(data: SettingsData): Map<string, RowFacts> {
  const rows = [...capacityRows(data), ...budgetRows(data), profileRow(data), retentionRow(data)];
  if ('values' in data) {
    const extra = installationRows(data);
    rows.push(extra.admin, extra.audit, ...extra.pool, ...extra.ceilings);
  }
  return new Map(rows.map((row) => [row.id, row]));
}

export interface Built {
  patch: InstallationPatch | ScopedOverridePatch | undefined;
  errors: Readonly<Record<string, string>>;
  /** For a value over a limit set elsewhere: where to raise that limit. */
  raise: Readonly<Record<string, RowLimit['raise']>>;
}

/** Limits chain pool → ceiling → budget, so three passes settle values raised together. */
const LIMIT_DEPTH = 3;
function parseDraft(data: SettingsData, draft: Draft, rows: Map<string, RowFacts>) {
  let leaves: Record<string, unknown> = {};
  let errors: Record<string, string> = {};
  for (let pass = 0; pass < LIMIT_DEPTH; pass += 1) {
    const known = leaves;
    leaves = {};
    errors = {};
    for (const [id, value] of Object.entries(draft)) {
      const row = rows.get(id);
      if (!row) continue;
      const parsed = parseRow(data, row, value, known);
      if (parsed.ok) leaves[id] = parsed.value;
      else errors[id] = parsed.error;
    }
  }
  return { leaves, errors };
}

/** Parses the draft into one patch: scoped levels send changed leaves, installation replaces whole groups. */
export function buildPatch(data: SettingsData, draft: Draft): Built {
  const rows = allRows(data);
  const { leaves, errors } = parseDraft(data, draft, rows);
  const raise: Record<string, RowLimit['raise']> = {};
  for (const id of Object.keys(errors)) {
    const limit = rowLimit(data, id, leaves);
    if (limit) raise[id] = limit.raise;
  }
  if (Object.keys(errors).length > 0 || Object.keys(leaves).length === 0) return { patch: undefined, errors, raise };
  return { patch: 'values' in data ? installationPatch(data, leaves) : scopedPatch(leaves), errors, raise };
}

function pick(leaves: Record<string, unknown>, group: string): Record<string, unknown> | undefined {
  const entries = Object.entries(leaves)
    .filter(([id]) => id.startsWith(`${group}.`))
    .map(([id, value]) => [id.slice(group.length + 1), value]);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function scopedPatch(leaves: Record<string, unknown>): ScopedOverridePatch {
  const budget = pick(leaves, 'budget');
  const runDefaults = {
    ...('engineProfile' in leaves ? { engineProfile: leaves.engineProfile as string | null } : {}),
    ...(budget ? { budget } : {}),
  };
  const capacity = pick(leaves, 'capacity');
  return {
    ...(Object.keys(runDefaults).length > 0 ? { runDefaults } : {}),
    ...(capacity ? { capacity } : {}),
    ...('retention.ageDays' in leaves
      ? { retention: leaves['retention.ageDays'] as ScopedOverridePatch['retention'] }
      : {}),
  } as ScopedOverridePatch;
}

function installationPatch(data: Installation, leaves: Record<string, unknown>): InstallationPatch {
  const values = data.values;
  const budget = pick(leaves, 'budget') as Partial<Budget> | undefined;
  const pool = pick(leaves, 'pool');
  const ceilings = pick(leaves, 'ceiling') as Partial<Budget> | undefined;
  const patch: InstallationPatch = {};
  if (budget || 'engineProfile' in leaves)
    patch.runDefaults = {
      engineProfile: (leaves.engineProfile as string | undefined) ?? values.runDefaults.engineProfile,
      budget: { ...values.runDefaults.budget, ...budget },
    };
  if (pool) patch.pool = { ...values.pool, ...pool };
  if (ceilings) patch.perRunCeilings = { ...values.perRunCeilings, ...ceilings };
  if ('retention.ageDays' in leaves) patch.retention = leaves['retention.ageDays'] as RetentionPolicy;
  if ('auditRetentionDays' in leaves) patch.auditRetentionDays = leaves.auditRetentionDays as number;
  if ('administratorName' in leaves) patch.administratorName = leaves.administratorName as string;
  return patch;
}
