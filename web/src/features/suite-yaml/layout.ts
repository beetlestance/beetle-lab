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
const CHECK = ['id', 'kind', 'path', 'name', 'operator', 'value', 'required'];
const SCENARIO = [
  ...['id', 'name', 'only', 'executor', 'startRate', 'rate', 'maxRate', 'stepRate', 'stepDuration', 'timeUnit'],
  ...['startVUs', 'vus', 'iterations', 'stages', 'duration', 'maxDuration', 'preAllocatedVUs', 'maxVUs'],
  ...['startTime', 'gracefulStop'],
];
const RULE = ['id', 'metric', 'stat', 'operator', 'value'];
const DATASET = ['id', 'kind', 'selection', 'column', 'start', 'end', 'step', 'input', 'rows'];
const SECRET = ['name', 'provider', 'locator', 'version'];
const ENTRY = ['requestId', 'weight', 'maxIterationsPerVu', 'wait'];

const request = (item: Obj): Obj =>
  ordered(
    'assertions' in item ? { ...item, assertions: each(item.assertions, (check) => ordered(check, CHECK)) } : item,
    REQUEST,
  );
const selection = (item: Obj): Obj =>
  ordered('entries' in item ? { ...item, entries: each(item.entries, (entry) => ordered(entry, ENTRY)) } : item, [
    'scenarioId',
    'entries',
  ]);
const plan = (item: Obj): Obj =>
  ordered(
    {
      ...item,
      scenarios: each(item.scenarios, (scenario) => ordered(scenario, SCENARIO)),
      slos: each(item.slos, (rule) => ordered(rule, RULE)),
    },
    ['version', 'scenarios', 'slos'],
  );
/** Orders the known containers only: bodies, rows and headers stay as they were written. */
export function layout(document: Obj): Obj {
  const next = { ...document };
  if ('requests' in next) next.requests = each(next.requests, request);
  if ('selections' in next) next.selections = each(next.selections, selection);
  if ('datasets' in next) next.datasets = each(next.datasets, (item) => ordered(item, DATASET));
  if ('secrets' in next) next.secrets = each(next.secrets, (item) => ordered(item, SECRET));
  if (isObj(next.loadPlan)) next.loadPlan = plan(next.loadPlan);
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
