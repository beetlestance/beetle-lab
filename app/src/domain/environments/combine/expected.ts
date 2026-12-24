import { withoutUnused } from '../select.js';
import type { Config } from '../types.js';
import { isObject } from './merge.js';
import { suiteOf } from './shape.js';
import type { Item, Suite } from './shape.js';

/** What one copy's identifiers are called in the combined suite. */
export interface Renames {
  readonly requests: ReadonlyMap<string, string>;
  readonly scenarios: ReadonlyMap<string, string>;
  readonly rules: ReadonlyMap<string, string>;
  /** By `request/assertion`, and `/assertion` for the readiness probe. */
  readonly checks: ReadonlyMap<string, string>;
}
const renamed = <T extends Item>(item: T, names: ReadonlyMap<string, string>, key = item.id): T => ({
  ...item,
  id: names.get(key) ?? item.id,
});
/** A copy's own configuration under the combined identifiers: what its environment has to resolve to. */
export function expected(config: Config, ids: Renames): Config {
  const suite = suiteOf(config);
  const request = (id: string) => ids.requests.get(id) ?? id;
  const result: Suite = {
    ...suite,
    requests: suite.requests.map((item) => ({
      ...renamed(item, ids.requests),
      assertions: (item.assertions as Item[]).map((check) => renamed(check, ids.checks, `${item.id}/${check.id}`)),
    })),
    selections: suite.selections.map((selection) => ({
      scenarioId: ids.scenarios.get(selection.scenarioId) ?? selection.scenarioId,
      entries: selection.entries.map((entry) => ({ ...entry, requestId: request(entry.requestId) })),
    })),
    loadPlan: {
      ...suite.loadPlan,
      scenarios: suite.loadPlan.scenarios.map((item) => renamed(item, ids.scenarios)),
      slos: suite.loadPlan.slos.map((item) => renamed(item, ids.rules)),
    },
    ...(suite.readiness?.assertions
      ? {
          readiness: {
            ...suite.readiness,
            assertions: suite.readiness.assertions.map((check) => renamed(check, ids.checks, `/${check.id}`)),
          },
        }
      : {}),
  };
  // Resolving drops the datasets and secret names an environment's requests do not use; so does this.
  return withoutUnused(result as unknown as Config);
}
const by =
  <T>(key: (item: T) => string) =>
  (items: readonly T[]): T[] =>
    [...items].sort((left, right) => (key(left) < key(right) ? -1 : key(left) > key(right) ? 1 : 0));
const byId = by<Item>((item) => item.id);
/** An input is its content: the same bytes uploaded twice are one input. */
const content = (value: unknown): unknown => (isObject(value) ? { sha256: value.sha256, bytes: value.bytes } : value);
function requestForm(item: Item): Item {
  const body = item.body as { input?: unknown } | undefined;
  return {
    ...item,
    assertions: byId(item.assertions as Item[]),
    ...(body?.input === undefined ? {} : { body: { ...body, input: content(body.input) } }),
  };
}
/** One form for two configurations to be compared in: the order of things with identifiers does not count. */
export function comparable(config: Config): unknown {
  const suite = suiteOf(config);
  return {
    ...suite,
    requests: byId(suite.requests.map(requestForm)),
    datasets: byId(
      suite.datasets.map((item) => (item.input === undefined ? item : { ...item, input: content(item.input) })),
    ),
    secrets: by<Suite['secrets'][number]>((item) => item.name)(suite.secrets),
    selections: by<Suite['selections'][number]>((item) => item.scenarioId)(suite.selections).map((selection) => ({
      ...selection,
      entries: by<Suite['selections'][number]['entries'][number]>((entry) => entry.requestId)(selection.entries),
    })),
    loadPlan: { ...suite.loadPlan, scenarios: byId(suite.loadPlan.scenarios), slos: byId(suite.loadPlan.slos) },
    ...(suite.readiness?.assertions
      ? { readiness: { ...suite.readiness, assertions: byId(suite.readiness.assertions) } }
      : {}),
  };
}
const nested = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';
/** The first place two values differ, or null. */
export function difference(left: unknown, right: unknown, path = ''): string | null {
  if (left === right) return null;
  if (!nested(left) || !nested(right) || Array.isArray(left) !== Array.isArray(right)) return path || '/';
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    // A key only one of them has compares against undefined, which no JSON value is.
    const found = difference(left[key], right[key], `${path}/${key}`);
    if (found !== null) return found;
  }
  return null;
}
