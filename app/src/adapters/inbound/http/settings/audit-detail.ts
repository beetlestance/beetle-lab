/** Decision 079: the audit row of a settings change says what changed, whoever made it. */
import { auditRetentionDays } from '../../../../domain/settings/index.js';
import { getSettings, patchScopedSettings } from '../../../../application/settings/index.js';
import type { InstallationValues } from '@beetle/contracts/api';

type PatchInput = Parameters<typeof patchScopedSettings>[0];
/** Free text about a person: the row says that it changed, not what it says. */
const PRIVATE: ReadonlySet<string> = new Set(['administratorName']);
const LIMIT = 512;

function leaves(value: unknown, path: string, found: Map<string, string>): Map<string, string> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) leaves(child, path ? `${path}.${key}` : key, found);
  } else if (path) found.set(path, JSON.stringify(value) ?? 'unset');
  return found;
}
/** With the days that apply while none were chosen, so the row always names the old number. */
const stored = (settings: object): unknown => {
  if (!('values' in settings)) return (settings as { overrides?: unknown }).overrides;
  const values = settings.values as InstallationValues;
  return { ...values, auditRetentionDays: auditRetentionDays(values) };
};

function fit(parts: readonly string[], names: readonly string[]): string {
  if (!parts.length) return 'No value changed';
  const full = parts.join('; ');
  return full.length <= LIMIT ? full : `Changed: ${names.join(', ')}`.slice(0, LIMIT);
}
/** Old and new stored values for each changed leaf. */
export function changedValues(before: unknown, after: unknown): string {
  const old = leaves(before, '', new Map());
  const next = leaves(after, '', new Map());
  const names = [...new Set([...old.keys(), ...next.keys()])].filter((name) => old.get(name) !== next.get(name));
  const parts = names.map((name) =>
    PRIVATE.has(name) ? `${name}: changed` : `${name}: ${old.get(name) ?? 'unset'} -> ${next.get(name) ?? 'unset'}`,
  );
  return fit(parts, names);
}
/** For a replayed request, whose old values are no longer the ones read: what it asked for. */
function requestedValues(patch: unknown): string {
  const asked = leaves(patch, '', new Map());
  const names = [...asked.keys()];
  const parts = names.map((name) => (PRIVATE.has(name) ? name : `${name}=${asked.get(name)}`));
  return fit(parts.length ? [`Repeated request: ${parts.join(', ')}`] : [], names);
}

export async function patchRecorded<S extends PatchInput['scope']>(
  note: ((detail: string) => void) | undefined,
  dependencies: Pick<PatchInput, 'reader' | 'store' | 'digest'>,
  scope: S,
  request: PatchInput['request'],
): ReturnType<typeof patchScopedSettings<S>> {
  const before = await getSettings(scope, dependencies.reader);
  const after = await patchScopedSettings({ ...dependencies, scope, request } as Parameters<
    typeof patchScopedSettings<S>
  >[0]);
  // A patch applies only to the version it names, so that version's values are exactly what it replaced.
  const exact = before.version === request.expectedVersion;
  note?.(exact ? changedValues(stored(before), stored(after)) : requestedValues(request.patch));
  return after;
}
