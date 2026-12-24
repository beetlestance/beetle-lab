import { isObj, list } from '../suite-editor/model.js';
import type { Obj } from '../suite-editor/model.js';

/** A config key order that reads well. Keys not named keep their order, after the named ones. */
function ordered(value: Obj, first: readonly string[]): Obj {
  const named = first.filter((key) => Object.hasOwn(value, key));
  const rest = Object.keys(value).filter((key) => !first.includes(key));
  return Object.fromEntries([...named, ...rest].map((key) => [key, value[key]]));
}
const each = (value: unknown, change: (item: Obj) => Obj): unknown =>
  Array.isArray(value) ? value.map((item) => (isObj(item) ? change(item) : (item as unknown))) : value;

const TOP = [
  'version',
  'target',
  'environments',
  'requests',
  'loadPlan',
  'selections',
  'datasets',
  'secrets',
  'readiness',
  'targetSampling',
  'recordings',
];
const REQUEST = ['id', 'name', 'only', 'method', 'path', 'query', 'headers', 'body', 'assertions'];
const SCENARIO = ['id', 'name', 'only', 'executor'];
const CHECK = ['id', 'kind', 'path', 'name', 'operator', 'value', 'required'];

const request = (item: Obj): Obj =>
  ordered(
    'assertions' in item ? { ...item, assertions: each(item.assertions, (check) => ordered(check, CHECK)) } : item,
    REQUEST,
  );
/** Orders the known containers only: bodies, rows and headers stay as they were written. */
export function layout(document: Obj): Obj {
  const next = { ...document };
  if ('requests' in next) next.requests = each(next.requests, request);
  if (isObj(next.loadPlan))
    next.loadPlan = ordered(
      { ...next.loadPlan, scenarios: each(next.loadPlan.scenarios, (item) => ordered(item, SCENARIO)) },
      ['version', 'scenarios', 'slos'],
    );
  return ordered(next, TOP);
}

/** Key order carries no meaning, so an edit keeps the draft's: only a real change marks the suite changed. */
export function likeBefore(next: unknown, before: unknown): unknown {
  if (Array.isArray(next)) return next.map((item, index) => likeBefore(item, list(before)[index]));
  if (!isObj(next)) return next;
  const old = isObj(before) ? before : {};
  const kept = Object.keys(old).filter((key) => Object.hasOwn(next, key));
  const added = Object.keys(next).filter((key) => !Object.hasOwn(old, key));
  return Object.fromEntries(
    [...kept, ...added].map((key) => [key, likeBefore(next[key], Object.hasOwn(old, key) ? old[key] : undefined)]),
  );
}
