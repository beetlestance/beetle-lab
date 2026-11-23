import type { ApiClientFailure } from '@beetle/contracts/api';
import type { Draft, RowFacts } from './model.js';

const groups: Readonly<Record<string, string>> = { budget: 'budget', pool: 'pool', perRunCeilings: 'ceiling' };

/** Maps an ApiError field path of a settings PATCH (with or without `/patch`) to its row id. */
export function rowForPath(path: string): string | undefined {
  const parts = path.split('/').slice(1);
  if (parts[0] === 'patch') parts.shift();
  if (parts[0] === 'runDefaults') parts.shift();
  const [head, leaf] = parts;
  if (head === 'engineProfile' || head === 'administratorName') return head;
  if (head === 'retention') return 'retention.ageDays';
  const group = head ? groups[head] : undefined;
  return group && leaf ? `${group}.${leaf}` : undefined;
}

/** One saved value Beetle refused, placed on its row. */
export interface RefusedRow {
  id: string;
  /** True when the reply named the field with a range code. */
  range: boolean;
}

/**
 * Which drafted rows a refused save was about. The reply's field paths win; without them a
 * draft of exactly one value is the only value the refusal can be about. Anything else is
 * not placed on a row.
 */
export function refusedRows(failure: ApiClientFailure, draft: Draft): RefusedRow[] {
  if (failure.protocol?.code !== 'invalid_value') return [];
  const named = failure.protocol.fields
    .map((field) => ({ id: rowForPath(field.path), range: field.code === 'range' }))
    .filter((row): row is RefusedRow => !!row.id && row.id in draft);
  if (named.length > 0) return named;
  const ids = Object.keys(draft);
  return ids.length === 1 ? [{ id: ids[0]!, range: false }] : [];
}

export function refusedRowText(row: RefusedRow): string {
  return row.range
    ? 'Outside the range allowed here. Beetle did not save it.'
    : 'Beetle did not accept this value. Nothing was saved.';
}

/** "Couldn’t save: Longest run allowed is outside the allowed range. Nothing was changed." */
export function refusalSummary(refused: readonly RefusedRow[], rows: ReadonlyMap<string, RowFacts>): string {
  const labels = refused.map((row) => rows.get(row.id)?.label ?? row.id);
  const subject = labels.join(' and ');
  const plural = labels.length > 1;
  const reason = refused.every((row) => row.range)
    ? `${plural ? 'are' : 'is'} outside the allowed range`
    : `${plural ? 'were' : 'was'} not accepted`;
  return `Couldn’t save: ${subject} ${reason}. Nothing was changed.`;
}
