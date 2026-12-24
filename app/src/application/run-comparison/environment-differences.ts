/**
 * What two runs made in different environments ran with. Everything is read from what each run stored: its values
 * and its configuration, never an environment or a person's values as they are now. A secret is named, never shown.
 */
import { encodeCanonicalJson } from '@beetle/contracts';
import type { RunComparisonEnvironmentDifference, RunComparisonEnvironmentDifferences } from '@beetle/contracts/api';
import type { Source } from './source.js';

type Kind = RunComparisonEnvironmentDifference['kind'];
type Entries = ReadonlyMap<string, unknown>;

const ITEMS = 64;
const TEXT = 200;
const same = (left: unknown, right: unknown): boolean =>
  encodeCanonicalJson(left ?? null, 1048576) === encodeCanonicalJson(right ?? null, 1048576);
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record) : []);
const cut = (text: string): string => (text.length > TEXT ? `${text.slice(0, TEXT - 1)}…` : text);

/** `key=value` for one scenario or rule, its nested settings as JSON; the id is the entry's name already. */
function settings(entry: Record<string, unknown>): string {
  return Object.keys(entry)
    .filter((key) => key !== 'id')
    .sort()
    .map((key) => `${key}=${typeof entry[key] === 'object' ? JSON.stringify(entry[key]) : String(entry[key])}`)
    .join(' ');
}
const byKey = (entries: readonly Record<string, unknown>[], key: string): Entries =>
  new Map(entries.map((entry) => [String(entry[key]), entry]));
const names = (left: Entries, right: Entries): string[] => [...new Set([...left.keys(), ...right.keys()])].sort();

function compared(kind: Kind, left: Entries, right: Entries, text: (entry: unknown) => string) {
  return names(left, right)
    .filter((name) => !same(left.get(name), right.get(name)))
    .map((name) => ({
      kind,
      name: cut(name),
      baseline: left.has(name) ? cut(text(left.get(name))) : null,
      run: right.has(name) ? cut(text(right.get(name))) : null,
    }));
}

function values(source: Source): Entries {
  return new Map(source.resolved.values.map((item) => [item.name, item.value]));
}

/** A secret's reference is compared and never written out. */
function secrets(left: Source, right: Source): RunComparisonEnvironmentDifference[] {
  const before = byKey(left.config.secrets.map(record), 'name');
  const after = byKey(right.config.secrets.map(record), 'name');
  return names(before, after)
    .filter((name) => !same(before.get(name), after.get(name)))
    .map((name) => ({
      kind: 'secret' as const,
      name: cut(name),
      baseline: before.has(name) ? 'used' : null,
      run: !after.has(name) ? null : before.has(name) ? 'used, another reference' : 'used',
    }));
}

const requestLine = (entry: unknown): string => {
  const request = record(entry);
  return `${String(request.method)} ${String(request.path)}`;
};
/** A request's method and path, and which of its other parts differ; no header or body content. */
function requests(left: Source, right: Source): RunComparisonEnvironmentDifference[] {
  const before = byKey(list(record(left.resolved.config).requests), 'id');
  const after = byKey(list(record(right.resolved.config).requests), 'id');
  return compared('request', before, after, requestLine).map((item) => {
    const one = record(before.get(item.name));
    const other = record(after.get(item.name));
    if (item.baseline === null || item.run === null) return item;
    const parts = [...new Set([...Object.keys(one), ...Object.keys(other)])]
      .filter((key) => !['id', 'method', 'path'].includes(key) && !same(one[key], other[key]))
      .sort();
    return parts.length ? { ...item, run: cut(`${item.run} (differs: ${parts.join(', ')})`) } : item;
  });
}

function planned(kind: 'load' | 'rule', key: 'scenarios' | 'slos', left: Source, right: Source) {
  const entries = (source: Source) => byKey(list(record(record(source.resolved.config).loadPlan)[key]), 'id');
  return compared(kind, entries(left), entries(right), (entry) => settings(record(entry)));
}

/** Null when both ran in the same environment, or neither in one. */
export function environmentDifferences(baseline: Source, source: Source): RunComparisonEnvironmentDifferences | null {
  if ((baseline.run.environment?.id ?? null) === (source.run.environment?.id ?? null)) return null;
  const items = [
    ...compared('value', values(baseline), values(source), String),
    ...secrets(baseline, source),
    ...requests(baseline, source),
    ...planned('load', 'scenarios', baseline, source),
    ...planned('rule', 'slos', baseline, source),
  ];
  return { items: items.slice(0, ITEMS), limited: items.length > ITEMS };
}
