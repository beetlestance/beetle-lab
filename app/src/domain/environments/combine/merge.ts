import { safeRelativePath } from '../address.js';
import { fieldType } from '../field-types.js';
import type { SuiteFile } from '../types.js';
import { usableValue } from './variables.js';
import type { Variables } from './variables.js';

/** One source's value at a place. */
export type Member = readonly [source: number, value: unknown];
export interface Place {
  /** Where it sits in a k6 configuration, which decides what may stand there. */
  readonly path: string;
  /** The same, as a person reads it. */
  readonly label: string;
  /** What a variable there would be called. */
  readonly stem: string;
}
export interface Merging {
  readonly files: ReadonlyMap<string, readonly SuiteFile[]>;
  /** Null to ask only whether the members can be one: nothing is made. */
  readonly variables: Variables | null;
  /** The files a variable chose, by name. */
  readonly chosen: Map<string, SuiteFile>;
  /** A difference in a file that no variable can express. */
  readonly needs?: ((source: number, content: { sha256: string; bytes: number }) => void) | undefined;
}
export type Merged = { readonly value: unknown } | { readonly failed: Place };

/** Filling never looks inside these, so nothing there is escaped or varies. */
const IDENTITY_KEYS: readonly string[] = ['id', 'requestId', 'scenarioId'];
/** Fields that say what a thing is rather than how much of it: a difference there makes separate entries. */
const STRUCTURAL: readonly RegExp[] = [
  /^(loadPlan\/)?version$/,
  /^requests\/\d+\/(method|body\/(kind|format))$/,
  /^(requests\/\d+|readiness)\/assertions\/\d+\/(kind|path|operator)$/,
  /^loadPlan\/scenarios\/\d+\/(executor|name)$/,
  /^loadPlan\/(slos\/\d+|scenarios\/\d+\/stopRule)\/(metric|stat|operator)$/,
  /^datasets\/\d+\/(kind|selection|column)$/,
  /^(recordings\/format|targetSampling\/units(\/.*)?)$/,
];
const INPUTS = /^(datasets\/\d+\/input|requests\/\d+\/body\/input)$/;
const PATHS = /^(requests\/\d+\/path|readiness\/path|targetSampling\/path|recordings\/\w+Path)$/;

export const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
/** A literal `${` written so that filling gives it back. */
export function escaped(value: unknown): unknown {
  if (typeof value === 'string') return value.split('${').join('$${');
  if (Array.isArray(value)) return value.map(escaped);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, IDENTITY_KEYS.includes(key) ? item : escaped(item)]),
  );
}
export function same(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left))
    return Array.isArray(right) && left.length === right.length && left.every((item, i) => same(item, right[i]));
  if (!isObject(left) || !isObject(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && same(left[key], right[key]))
  );
}
const child = (place: Place, key: string | number, stem = place.stem): Place => ({
  path: place.path.length > 256 ? place.path : `${place.path}${place.path ? '/' : ''}${key}`,
  label: place.label.length > 256 ? place.label : `${place.label}/${key}`,
  stem,
});
const KEY_STEMS: Readonly<Record<string, string>> = {
  target: 'STAGE_TARGET',
  durationMs: 'WAIT_MS',
  path: 'PATH',
  name: 'REQUEST_NAME',
};
/** Named after the field itself; a list keeps the name of the field that holds it. */
const stemFor = (place: Place, key: string): string => {
  if (place.path === '' && key === 'target') return 'TARGET_URL';
  if (/assertions\/\d+$/.test(place.path) && key === 'value') return 'EXPECTED';
  return KEY_STEMS[key] ?? key;
};
function variable(merging: Merging, values: Map<number, string>, place: Place): Merged {
  const name = merging.variables?.use(place.stem, values, place.label);
  return { value: `\${${name}}` };
}
type Content = { id: string; sha256: string; bytes: number };
/** The same bytes are the same input. Different ones are chosen by the name of an upload that holds them. */
function inputs(merging: Merging, members: readonly Member[], place: Place): Merged {
  const contents = members.map(([source, value]) => [source, value as Content] as const);
  const [, first] = contents[0]!;
  if (contents.every(([, item]) => item.sha256 === first.sha256 && item.bytes === first.bytes)) return { value: first };
  const names = new Map<number, string>();
  const chosen: SuiteFile[] = [];
  for (const [source, { sha256, bytes }] of contents) {
    const file = merging.files.get(`${sha256}:${bytes}`)?.find((item) => usableValue(item.name));
    if (!file) {
      merging.needs?.(source, { sha256, bytes });
      return { failed: place };
    }
    names.set(source, file.name);
    chosen.push(file);
  }
  if (merging.variables) for (const file of chosen) merging.chosen.set(file.name, file);
  return variable(merging, names, { ...place, stem: place.path.startsWith('datasets') ? 'DATA_FILE' : 'BODY_FILE' });
}
/** Whether filling a `${NAME}` at this place gives every source back exactly what it had. */
function canVary(members: readonly Member[], place: Place, parent: unknown): boolean {
  if (STRUCTURAL.some((pattern) => pattern.test(place.path))) return false;
  const type = fieldType(place.path, parent);
  const kind = typeof members[0]![1];
  if (members.some(([, value]) => typeof value !== kind)) return false;
  if (kind === 'number') return type === 'number' && members.every(([, value]) => plainNumber(value as number));
  if (kind === 'boolean') return type === 'boolean';
  if (kind !== 'string' || type !== 'text') return false;
  const isPath = PATHS.test(place.path);
  return members.every(([, value]) => usableValue(value as string) && (!isPath || safeRelativePath(value as string)));
}
const plainNumber = (value: number): boolean => /^-?(0|[1-9][0-9]{0,15})(\.[0-9]{1,9})?$/.test(String(value));
function leaf(merging: Merging, members: readonly Member[], place: Place, parent: unknown): Merged {
  const [, first] = members[0]!;
  if (members.every(([, value]) => value === first)) return { value: escaped(first) };
  if (!canVary(members, place, parent)) return { failed: place };
  const values = new Map(members.map(([source, value]) => [source, String(value)]));
  return variable(merging, values, place);
}
function list(merging: Merging, members: readonly Member[], place: Place): Merged {
  const [, first] = members[0]! as readonly [number, unknown[]];
  if (members.some(([, value]) => (value as unknown[]).length !== first.length)) return { failed: place };
  const result: unknown[] = [];
  for (let index = 0; index < first.length; index++) {
    const items = members.map(([source, value]) => [source, (value as unknown[])[index]] as const);
    const merged = merge(merging, items, child(place, index), first);
    if ('failed' in merged) return merged;
    result.push(merged.value);
  }
  return { value: result };
}
function record(merging: Merging, members: readonly Member[], place: Place): Merged {
  const [, first] = members[0]! as readonly [number, Record<string, unknown>];
  const keys = Object.keys(first);
  const shaped = members.every(([, value]) => {
    const item = value as object;
    return Object.keys(item).length === keys.length && keys.every((key) => Object.hasOwn(item, key));
  });
  if (!shaped) return { failed: place };
  const result: [string, unknown][] = [];
  for (const key of keys) {
    const items = members.map(([source, value]) => [source, (value as Record<string, unknown>)[key]] as const);
    if (IDENTITY_KEYS.includes(key)) {
      if (items.some(([, value]) => !same(value, first[key]))) return { failed: child(place, key) };
      result.push([key, first[key]]);
      continue;
    }
    const merged = merge(merging, items, child(place, key, stemFor(place, key)), first);
    if ('failed' in merged) return merged;
    result.push([key, merged.value]);
  }
  return { value: Object.fromEntries(result) };
}
/** One template that gives each member back, or the first place where none can. */
export function merge(merging: Merging, members: readonly Member[], place: Place, parent: unknown): Merged {
  if (members.every(([, value]) => isObject(value)))
    return INPUTS.test(place.path) ? inputs(merging, members, place) : record(merging, members, place);
  if (members.every(([, value]) => Array.isArray(value))) return list(merging, members, place);
  if (members.some(([, value]) => value !== null && typeof value === 'object')) return { failed: place };
  return leaf(merging, members, place, parent);
}
