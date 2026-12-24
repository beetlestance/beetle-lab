import type { SuiteFile } from '../types.js';
import { alignChecks } from './checks.js';
import { align, freeId } from './match.js';
import type { Named, Slot } from './match.js';
import { merge } from './merge.js';
import type { Member, Merging } from './merge.js';
import type { Report } from './report.js';
import { without } from './shape.js';
import type { Item, Request, Suite } from './shape.js';
import type { Difference } from './types.js';
import type { Variables } from './variables.js';

export const LIMIT = 64;
export interface Build {
  readonly report: Report;
  readonly suites: readonly Suite[];
  readonly variables: Variables;
  readonly files: ReadonlyMap<string, readonly SuiteFile[]>;
  readonly chosen: Map<string, SuiteFile>;
  readonly needs?: Merging['needs'];
}
/** To ask whether things can be one, without making anything. */
export const asking = (build: Build): Merging => ({ files: build.files, variables: null, chosen: build.chosen });
export const making = (build: Build): Merging => ({ ...asking(build), variables: build.variables, needs: build.needs });
export type Limited = { id: string; environments: string[] };
/** An identifier for the further entries of one thing, named after an environment that has it. */
export function variantId(build: Build, id: string, source: number, taken: ReadonlySet<string>): string {
  const environment = build.report.sources[source]!.environment.name.toLowerCase();
  const suffix = environment.replace(/[^a-z0-9_-]/g, '_').slice(0, 20);
  return freeId(`${id.slice(0, 43)}_${suffix}`, taken);
}
export function reasonOf(build: Build, groups: number, group: number): NonNullable<Difference['reason']> {
  if (groups > 1) return 'differs';
  return group < build.suites.length ? 'not_in_every_copy' : 'may_write';
}
export function cannotMatch(build: Build, kind: string, ambiguous: readonly { source: number; label: string }[]): void {
  for (const { source, label } of ambiguous) {
    const message = `${kind} ${label} of ${build.report.names([source])} could be either of two in the other copies; give the same ones the same id and name`;
    build.report.problem('ambiguous', `/${kind}s`, message);
  }
}
/** The members that can be written once, in the order of their first. */
export function grouped<T>(members: readonly T[], fits: (group: readonly T[], member: T) => boolean): T[][] {
  const groups: T[][] = [];
  for (const member of members) {
    const group = groups.find((item) => fits(item, member));
    if (group) group.push(member);
    else groups.push([member]);
  }
  return groups;
}
interface Placed {
  readonly requests: Record<string, unknown>[];
  readonly only: Limited[];
  readonly ids: Map<string, string>[];
  /** By source and then `request/assertion` of the source. */
  readonly checks: Map<string, string>[];
}
/** Each member's request without its identifier, with its assertions lined up against the others'. */
function normalised(build: Build, slot: Slot<Request>, placed: Placed): Member[] {
  const owners = build.suites.map((_, source) => slot.members.get(source)?.item.assertions as Item[] | undefined);
  const name = slot.members.values().next().value!.item.name;
  const checks = alignChecks(build.report, owners, `request ${name}`);
  return [...slot.members].map(([source, { item }]) => {
    for (const [from, to] of checks.ids[source]!) placed.checks[source]!.set(`${item.id}/${from}`, to);
    return [source, { ...without(item, 'id'), assertions: checks.lists[source] }] as const;
  });
}
const place = (label: string) => ({ path: 'requests/0', label, stem: '' });
function addVariant(
  build: Build,
  placed: Placed,
  slot: Slot<Request>,
  variant: { id: string; group: Member[]; groups: number },
): void {
  const { id, group, groups } = variant;
  const sources = group.map(([source]) => source);
  const { name, method } = group[0]![1] as Request;
  const merged = merge(making(build), group, place(`request ${name}`), null);
  if ('failed' in merged) return;
  placed.requests.push({ id, ...(merged.value as object) });
  for (const source of sources) placed.ids[source]!.set(slot.members.get(source)!.id, id);
  const prod = build.report.sources.some((source) => source.environment.type === 'prod');
  if (sources.length === build.suites.length && !(prod && method !== 'GET')) return;
  const environments = build.report.environmentIds(sources);
  placed.only.push({ id, environments });
  const reason = reasonOf(build, groups, sources.length);
  build.report.difference({ handled: 'only', field: `request ${method} ${name}`, name, reason, environments });
}
/** One entry for each form a request takes, each limited to the environments whose copy had it. */
export function combineRequests(build: Build): Placed {
  const named = build.suites.map((suite) =>
    suite.requests.map((item): Named<Request> => ({ id: item.id, name: item.name, item })),
  );
  const { slots, ambiguous } = align(named, LIMIT + 1);
  cannotMatch(build, 'request', ambiguous);
  const placed: Placed = {
    requests: [],
    only: [],
    ids: build.suites.map(() => new Map()),
    checks: build.suites.map(() => new Map()),
  };
  const taken = new Set(slots.map((slot) => slot.id));
  for (const slot of slots) {
    const fits = (group: readonly Member[], member: Member) =>
      !('failed' in merge(asking(build), [group[0]!, member], place(''), null));
    const groups = grouped(normalised(build, slot, placed), fits);
    for (const [index, group] of groups.entries()) {
      if (placed.requests.length >= LIMIT) {
        build.report.problem('too_large', '/requests', `The combined suite would need more than ${LIMIT} requests`);
        return placed;
      }
      const id = index === 0 ? slot.id : variantId(build, slot.id, group[0]![0], taken);
      taken.add(id);
      addVariant(build, placed, slot, { id, group, groups: groups.length });
    }
  }
  return placed;
}
