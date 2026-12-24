import { envProblems } from '../environments/envText.js';
import { isObj, list, text as textOf } from '../suite-editor/model.js';
import type { Obj, Problem } from '../suite-editor/model.js';
import type { Entry, Only, PartDraft } from '../suite-environments/part.js';
import { formatDraft } from '../suites/draft.js';
import type { Config } from '../suites/draft.js';
import { fieldProblems } from './fields.js';
import { lineOf, readSource } from './source.js';
import type { LineError } from './source.js';
import type { Named } from './write.js';

export type YamlRead = { errors: LineError[]; comments: boolean; value?: { config: Config; part: PartDraft } };
export type Known = {
  /** The environments of the organization. */
  names: readonly Named[];
  /** Those the suite already lists, so that an archived one can stay under its identifier. */
  listed: readonly string[];
};
const VALUES_LIMIT = 262_144;
const escape = (part: string) => part.replace(/~/g, '~0').replace(/\//g, '~1');

type Reading = Known & { found: Problem[] };
const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
function environmentId(reading: Reading, written: unknown, path: string): string | undefined {
  const name = textOf(written);
  const id =
    reading.names.find((item) => same(item.name, name))?.id ??
    [...reading.listed, ...reading.names.map((item) => item.id)].find((item) => same(item, name));
  if (id === undefined) {
    const all = reading.names.map((item) => item.name).join(', ');
    const message = `No environment is named "${String(written)}". ${all ? `There is: ${all}.` : 'There are none yet.'}`;
    reading.found.push({ path, message });
  }
  return id;
}
/** An entry holds its values and nothing else; nothing at all is no values. */
function valuesText(reading: Reading, entry: unknown, path: string): string {
  if (entry === null || entry === undefined) return '';
  const unknown = isObj(entry) ? Object.keys(entry).find((key) => key !== 'values') : undefined;
  if (!isObj(entry) || unknown !== undefined) {
    const at = unknown === undefined ? path : `${path}/${escape(unknown)}`;
    reading.found.push({ path: at, message: 'An environment holds only "values".' });
    return '';
  }
  const value = entry.values ?? '';
  if (typeof value === 'string' && value.length <= VALUES_LIMIT) return value;
  reading.found.push({ path: `${path}/values`, message: 'Write values as NAME=value lines after "values: |".' });
  return '';
}
function values(reading: Reading, entry: unknown, path: string): string {
  const value = valuesText(reading, entry, path);
  for (const problem of envProblems(value).slice(0, 4)) {
    const line = /^Line (\d+): /.exec(problem);
    const said = problem.slice(line?.[0].length);
    reading.found.push({ path: `${path}/values/${line?.[1]}`, message: said.charAt(0).toUpperCase() + said.slice(1) });
  }
  return value;
}
function environments(reading: Reading, written: unknown): Entry[] {
  if (written === undefined || written === null) return [];
  if (!isObj(written)) {
    reading.found.push({ path: '/environments', message: 'List environments by name, each with its values.' });
    return [];
  }
  const entries: Entry[] = [];
  for (const [name, entry] of Object.entries(written)) {
    const path = `/environments/${escape(name)}`;
    const id = environmentId(reading, name, path);
    if (id === undefined) continue;
    if (entries.some((item) => same(item.environmentId, id)))
      reading.found.push({ path, message: `"${name}" is listed twice.` });
    else entries.push({ environmentId: id, values: values(reading, entry, path) });
  }
  return entries;
}

type Limits = { reading: Reading; supported: readonly Entry[] };
/** The environments one `only` names, all of them among those the suite lists. */
function named({ reading, supported }: Limits, written: unknown, path: string): string[] {
  if (!Array.isArray(written) || !written.length) {
    const message = '"only" lists at least one environment, such as [local]. Leave it out to say nothing.';
    reading.found.push({ path, message });
    return [];
  }
  const ids = list(written).flatMap((name, index) => {
    const id = environmentId(reading, name, `${path}/${index}`);
    if (id === undefined) return [];
    if (!supported.some((entry) => same(entry.environmentId, id)))
      reading.found.push({ path, message: `Add "${String(name)}" under environments, or remove it from "only".` });
    return [id];
  });
  return [...new Set(ids)];
}
/** Takes `only` out of each request or scenario; the API keeps it apart, by identifier. */
function taken(limits: Limits, items: unknown, path: string, only: { id: string; environments: string[] }[]): unknown {
  if (!Array.isArray(items)) return items;
  return list(items).map((item, index) => {
    if (!isObj(item) || !('only' in item)) return item;
    const { only: written, ...rest } = item;
    const at = `${path}/${index}/only`;
    const environments = named(limits, written, at);
    const id = textOf(rest.id);
    const before = only.find((entry) => entry.id === id);
    if (!id) limits.reading.found.push({ path: at, message: 'Give it an "id" before limiting it with "only".' });
    else if (before && before.environments.join() !== environments.join())
      limits.reading.found.push({ path: at, message: `Two entries with id "${id}" have a different "only".` });
    else if (!before && environments.length) only.push({ id, environments });
    return rest;
  });
}
function split(limits: Limits, document: Obj): { config: Obj; only: Only } {
  const config = { ...document };
  delete config.environments;
  const requests: { id: string; environments: string[] }[] = [];
  const scenarios: { id: string; environments: string[] }[] = [];
  if ('requests' in config) config.requests = taken(limits, config.requests, '/requests', requests);
  const plan = config.loadPlan;
  if (isObj(plan) && 'scenarios' in plan)
    config.loadPlan = { ...plan, scenarios: taken(limits, plan.scenarios, '/loadPlan/scenarios', scenarios) };
  const only: Only = { ...(requests.length ? { requests } : {}), ...(scenarios.length ? { scenarios } : {}) };
  for (const key of ['targetSampling', 'recordings'] as const) {
    const section = config[key];
    if (!isObj(section) || !('only' in section)) continue;
    const { only: written, ...rest } = section;
    only[key] = named(limits, written, `/${key}/only`);
    config[key] = rest;
  }
  return { config, only };
}
function interpret(document: unknown, known: Known): { found: Problem[]; value?: YamlRead['value'] } {
  const reading: Reading = { ...known, found: [] };
  if (!isObj(document)) return { found: [{ path: '', message: 'A suite is a mapping, such as "version: 1".' }] };
  const supported = environments(reading, document.environments);
  const { config, only } = split({ reading, supported }, document);
  const found = [...reading.found, ...fieldProblems(config)];
  if (found.length) return { found };
  try {
    formatDraft(config);
  } catch {
    return { found: [{ path: '', message: 'The configuration is larger than 1 MiB or its JSON limits.' }] };
  }
  return { found, value: { config, part: { environments: supported, only } } };
}
/** YAML text to the configuration and environments part the API takes, or what stops that, by line. */
export function fromYaml(text: string, known: Known): YamlRead {
  const source = readSource(text);
  const { comments } = source;
  if (source.errors.length || !source.document) return { errors: source.errors, comments };
  const { found, value } = interpret(source.document.toJS(), known);
  const errors = found
    .slice(0, 20)
    .map((problem) => ({ line: lineOf(source, problem.path) ?? 1, message: problem.message }));
  return { errors, comments, ...(value ? { value } : {}) };
}
