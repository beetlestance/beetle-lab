import type { ApiClientFailure } from '@beetle/contracts/api';
import type { Draft, RowFacts } from './model.js';

/** Request bodies nest under `patch`; settings refusals point into `values` or `overrides`. */
const roots: ReadonlySet<string> = new Set(['patch', 'values', 'overrides']);
/** Values that are a row by themselves, under their own name. */
const single: ReadonlySet<string> = new Set(['engineProfile', 'administratorName', 'auditRetentionDays']);
const groups: Readonly<Record<string, string>> = {
  budget: 'budget',
  pool: 'pool',
  perRunCeilings: 'ceiling',
  capacity: 'capacity',
};

/**
 * Maps an ApiError field path to its row id: settings refusals point into the resource
 * (`/values/...` or `/overrides/...`); request paths (with or without `/patch`) also map.
 */
export function rowForPath(path: string): string | undefined {
  const parts = path.split('/').slice(1);
  if (roots.has(parts[0] ?? '')) parts.shift();
  if (parts[0] === 'runDefaults') parts.shift();
  const [head, leaf] = parts;
  if (head && single.has(head)) return head;
  if (head === 'retention') return 'retention.ageDays';
  const group = head ? groups[head] : undefined;
  return group && leaf ? `${group}.${leaf}` : undefined;
}

type Reason = NonNullable<NonNullable<ApiClientFailure['protocol']>['fields'][number]['reason']>;

/** One saved value Beetle refused, placed on its row. */
export interface RefusedRow {
  id: string;
  /** True when the reply named the field with a range code. */
  range: boolean;
  /** The reply's plain reason for this field, when it gave one. */
  reason: Reason | undefined;
}

/**
 * Which drafted rows a refused save was about. The reply's field paths win; without them a
 * draft of exactly one value is the only value the refusal can be about. Anything else is
 * not placed on a row.
 */
export function refusedRows(failure: ApiClientFailure, draft: Draft): RefusedRow[] {
  if (failure.protocol?.code !== 'invalid_value') return [];
  const named = failure.protocol.fields
    .map((field) => ({ id: rowForPath(field.path), range: field.code === 'range', reason: field.reason }))
    .filter((row): row is RefusedRow => !!row.id && row.id in draft);
  if (named.length > 0) return named;
  const ids = Object.keys(draft);
  return ids.length === 1 ? [{ id: ids[0]!, range: false, reason: undefined }] : [];
}

const reasonText: Record<Reason, string> = {
  out_of_range: 'Outside the range allowed here.',
  above_ceiling: 'Above the installation’s per-run ceiling.',
  above_pool: 'Above the shared capacity for all runs.',
  above_storage: 'Output for all runs and the free-space reserve together exceed storage.',
  above_runtime: 'More than this machine can give one run.',
  unsupported_profile: 'Not an engine profile this installation supports.',
  rule_required: 'Keep at least one rule on, or choose Off.',
  below_smallest_run: 'Less than the smallest run an engine accepts.',
};

/** The limit side of a pair: a ceiling under the default, or a pool under a ceiling. */
function limitText(row: RefusedRow): string | undefined {
  if (row.reason === 'above_ceiling' && row.id.startsWith('ceiling.')) return 'Below the default for new runs.';
  if (row.reason === 'above_pool' && row.id.startsWith('pool.')) return 'Below the per-run ceiling.';
  return undefined;
}

export function refusedRowText(row: RefusedRow): string {
  const reason = row.reason && (limitText(row) ?? reasonText[row.reason]);
  if (reason) return `${reason} Beetle did not save it.`;
  return row.range
    ? 'Outside the range allowed here. Beetle did not save it.'
    : 'Beetle did not accept this value. Nothing was saved.';
}

/** "Couldn’t save: Default run time is outside the allowed range. Nothing was changed." */
export function refusalSummary(refused: readonly RefusedRow[], rows: ReadonlyMap<string, RowFacts>): string {
  const labels = refused.map((row) => rows.get(row.id)?.label ?? row.id);
  const subject = labels.join(' and ');
  const plural = labels.length > 1;
  const reason = refused.every((row) => row.range)
    ? `${plural ? 'are' : 'is'} outside the allowed range`
    : `${plural ? 'were' : 'was'} not accepted`;
  return `Couldn’t save: ${subject} ${reason}. Nothing was changed.`;
}
