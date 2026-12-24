import { alignChecks } from './checks.js';
import { align } from './match.js';
import type { Named } from './match.js';
import { merge } from './merge.js';
import type { Member, Place } from './merge.js';
import { making } from './requests.js';
import type { Build } from './requests.js';
import { without } from './shape.js';
import type { Item, Secret } from './shape.js';

/** What `only` cannot limit: a difference that no variable expresses stops the combination. */
function refuse(build: Build, place: Place, sources: readonly number[], why: string): void {
  const environments = build.report.environmentIds(sources);
  build.report.difference({ handled: 'not_combinable', field: place.label, environments });
  const message = `${place.label} ${why} (${build.report.names(sources)})`;
  build.report.problem('not_combinable', `/${place.path}`, message);
}
function one(build: Build, members: readonly Member[], place: Place): unknown {
  const merged = merge(making(build), members, place, null);
  if (!('failed' in merged)) return merged.value;
  const sources = members.map(([source]) => source);
  refuse(build, merged.failed, sources, 'differs between the copies and cannot be a variable');
  return undefined;
}
const present = (values: readonly unknown[]): Member[] =>
  values.flatMap((value, source): Member[] => (value === undefined ? [] : [[source, value]]));
const everywhere = (build: Build, members: readonly Member[]) => members.length === build.suites.length;

function readiness(build: Build, ids: Map<string, string>[]): unknown {
  const probes = build.suites.map((suite) => suite.readiness);
  const members = present(probes);
  if (!members.length) return undefined;
  const place = { path: 'readiness', label: 'readiness probe', stem: '' };
  if (!everywhere(build, members)) {
    const sources = members.map(([source]) => source);
    refuse(build, place, sources, 'is only in some copies and cannot be limited to them');
    return undefined;
  }
  const checks = alignChecks(
    build.report,
    probes.map((probe) => probe!.assertions),
    place.label,
  );
  checks.ids.forEach((found, source) => {
    for (const [from, to] of found) ids[source]!.set(`/${from}`, to);
  });
  const lined = probes.map((probe, source): Member => [source, { ...probe, assertions: checks.lists[source] }]);
  return one(build, lined, place);
}
/** Target sampling and recordings may be limited as a whole, but take one form. */
function probe(build: Build, key: 'targetSampling' | 'recordings', only: Record<string, unknown>): unknown {
  const members = present(build.suites.map((suite) => suite[key]));
  if (!members.length) return undefined;
  const label = key === 'recordings' ? 'recordings' : 'target sampling';
  if (!everywhere(build, members)) {
    const environments = build.report.environmentIds(members.map(([source]) => source));
    only[key] = environments;
    build.report.difference({ handled: 'only', field: label, reason: 'not_in_every_copy', environments });
  }
  return one(build, members, { path: key, label, stem: '' });
}
const ruleName = (rule: Item): string => `${String(rule.metric)} ${String(rule.stat)} ${String(rule.operator)}`;
function rules(build: Build, ids: Map<string, string>[]): unknown[] {
  const named = build.suites.map((suite) =>
    suite.loadPlan.slos.map((item): Named<Item> => ({ id: item.id, name: ruleName(item), item })),
  );
  const { slots, ambiguous, ids: found } = align(named, 129);
  found.forEach((map, source) => {
    for (const [from, to] of map) ids[source]!.set(from, to);
  });
  for (const { source } of ambiguous)
    build.report.problem(
      'ambiguous',
      '/loadPlan/slos',
      `A pass rule of ${build.report.names([source])} could be either of two; give the same ones the same id`,
    );
  if (slots.length > 128) build.report.problem('too_large', '/loadPlan/slos', 'More than 128 pass rules');
  return slots.slice(0, 128).flatMap((slot) => {
    const members = [...slot.members].map(([source, { item }]): Member => [source, without(item, 'id')]);
    const rule = slot.members.values().next().value!.item;
    const stem = `${String(rule.metric)}_${String(rule.stat)}`;
    const place = { path: 'loadPlan/slos/0', label: `pass rule ${ruleName(rule)}`, stem };
    if (!everywhere(build, members)) {
      const sources = members.map(([source]) => source);
      refuse(build, place, sources, 'is only in some copies and pass rules cannot be limited');
      return [];
    }
    const merged = one(build, members, place);
    return merged ? [{ id: slot.id, ...(merged as object) }] : [];
  });
}
/** A dataset only some copies declare is kept: an environment whose requests do not use it drops it. */
function datasets(build: Build): unknown[] {
  const named = build.suites.map((suite) =>
    suite.datasets.map((item): Named<Item> => ({ id: item.id, name: null, item })),
  );
  const { slots } = align(named, 65);
  if (slots.length > 64) build.report.problem('too_large', '/datasets', 'More than 64 datasets');
  return slots.slice(0, 64).flatMap((slot) => {
    const members = [...slot.members].map(([source, { item }]): Member => [source, without(item, 'id')]);
    const merged = one(build, members, { path: 'datasets/0', label: `dataset ${slot.id}`, stem: slot.id });
    return merged ? [{ id: slot.id, ...(merged as object) }] : [];
  });
}
/** Names only: each environment supplies the reference. The first copy's stands in the shared setup. */
function secrets(build: Build): Secret[] {
  const found = new Map<string, Secret>();
  for (const suite of build.suites)
    for (const secret of suite.secrets) if (!found.has(secret.name)) found.set(secret.name, secret);
  if (found.size > 64) build.report.problem('too_large', '/secrets', 'More than 64 secret names');
  return [...found.values()].slice(0, 64);
}
export function combineShared(build: Build) {
  const ruleIds = build.suites.map(() => new Map<string, string>());
  const checkIds = build.suites.map(() => new Map<string, string>());
  const only: Record<string, unknown> = {};
  const root = (key: 'version' | 'target') =>
    one(
      build,
      build.suites.map((suite, source): Member => [source, suite[key]]),
      { path: key, label: key, stem: key === 'target' ? 'TARGET_URL' : key },
    );
  const planVersion = one(
    build,
    build.suites.map((suite, source): Member => [source, suite.loadPlan.version]),
    { path: 'loadPlan/version', label: 'load plan version', stem: 'version' },
  );
  const config: Record<string, unknown> = {
    version: root('version'),
    target: root('target'),
    datasets: datasets(build),
    secrets: secrets(build),
  };
  const optional = {
    readiness: readiness(build, checkIds),
    targetSampling: probe(build, 'targetSampling', only),
    recordings: probe(build, 'recordings', only),
  };
  for (const [key, value] of Object.entries(optional)) if (value !== undefined) config[key] = value;
  return { config, plan: { version: planVersion, slos: rules(build, ruleIds) }, only, ruleIds, checkIds };
}
