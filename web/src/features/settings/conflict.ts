import { useQuery } from '@tanstack/react-query';
import type { SettingsScope } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import type { SettingsData } from './intents.js';
import { settingsRead } from './intents.js';
import type { Draft, DraftValue, RowFacts } from './model.js';
import { allRows } from './patch.js';

/** One drafted value next to what is saved now: "Memory per run: yours 2 GB, now 1 GB". */
export interface ConflictLine {
  id: string;
  label: string;
  yours: string;
  now: string;
}

/**
 * Settings / Changed elsewhere: the 409 carries no values, so the page reads the level once
 * more while the overlay is open. Nothing replaces the page's data until Reload settings.
 */
export function useLatestSettings(key: readonly string[], scope: SettingsScope, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: ['settings-latest', ...key],
    queryFn: ({ signal }) => readResult(settingsRead(api, scope, signal)),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

function withUnit(text: string, row: RowFacts): string {
  return row.unit && text !== 'Off' && text !== '' ? `${text} ${row.unit.label}` : text;
}

function yoursText(row: RowFacts, value: DraftValue): string {
  if (value.kind === 'inherit') {
    const from = [row.inheritedValue, row.inheritsFrom && `from ${row.inheritsFrom}`].filter(Boolean).join(' ');
    return from ? `inherit ${from}` : 'inherit';
  }
  return withUnit(value.text.trim(), row) || 'empty';
}

function nowText(row: RowFacts): string {
  const text = withUnit(row.text, row) || 'not set';
  return row.setHere ? text : `${text} (${row.origin.toLowerCase()})`;
}

/**
 * Each drafted row with its value as typed (in the unit it was typed in, from `base`) and
 * the value saved now (from `latest`), so the reader can decide before applying theirs again.
 */
export function conflictLines(base: SettingsData, latest: SettingsData, draft: Draft): ConflictLine[] {
  const typed = allRows(base);
  const saved = allRows(latest);
  return Object.entries(draft).flatMap(([id, value]) => {
    const before = typed.get(id);
    const now = saved.get(id);
    if (!before || !now) return [];
    return [{ id, label: now.label, yours: yoursText(before, value), now: nowText(now) }];
  });
}
