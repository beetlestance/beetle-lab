import { parseValues } from './env-text.js';
import type { RunValue, SecretReference, ValueLevel } from './types.js';

/** What each level sets for one environment; the later level wins. */
export interface LevelValues {
  readonly organization: string;
  readonly workspace: string;
  readonly suite: string;
  /** Only in a local environment, and only the starting person's own. */
  readonly person: string;
}
const ORDER: readonly ValueLevel[] = ['organization', 'workspace', 'suite', 'person'];

export function mergeValues(levels: LevelValues): Map<string, RunValue> {
  const merged = new Map<string, RunValue>();
  for (const level of ORDER)
    for (const { name, value } of parseValues(levels[level]).values) merged.set(name, { name, value, level });
  return merged;
}
export interface LeveledSecret extends SecretReference {
  readonly level: 'organization' | 'workspace';
}
/** A secret is a reference set by an administrator; a suite or a person never overrides it. */
export function mergeSecrets(
  organization: readonly SecretReference[],
  workspace: readonly SecretReference[],
): Map<string, LeveledSecret> {
  const merged = new Map<string, LeveledSecret>();
  for (const secret of organization) merged.set(secret.name, { ...secret, level: 'organization' });
  for (const secret of workspace) merged.set(secret.name, { ...secret, level: 'workspace' });
  return merged;
}
/** Longer than this is no address and no file name. */
const FILLED_CHARACTERS = 4096;
/**
 * `${NAME}` filled where a value is known, for comparing an address; anything else stays as written. Values stop being
 * filled in once the text would pass the limit, so a repeated long value cannot grow without bound.
 */
export function fillText(text: string, values: ReadonlyMap<string, RunValue>): string {
  let length = text.length;
  return text.replace(/\$\{([^{}]*)\}/g, (whole, name: string) => {
    const value = values.get(name)?.value;
    if (value === undefined || length + value.length - whole.length > FILLED_CHARACTERS) return whole;
    length += value.length - whole.length;
    return value;
  });
}
