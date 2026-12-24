import { align } from './match.js';
import type { Named, Slot } from './match.js';
import { merge } from './merge.js';
import type { Member } from './merge.js';
import { asking, cannotMatch, grouped, LIMIT, making, reasonOf, variantId } from './requests.js';
import type { Build, Limited } from './requests.js';
import { without } from './shape.js';
import type { Entry, Scenario } from './shape.js';

interface Ran {
  readonly source: number;
  readonly definition: Record<string, unknown>;
  /** The request mix under the combined request identifiers. */
  readonly entries: Map<string, Entry>;
}
interface Placed {
  readonly scenarios: Record<string, unknown>[];
  readonly selections: { scenarioId: string; entries: unknown[] }[];
  readonly only: Limited[];
  readonly ids: Map<string, string>[];
}
const at = (label: string) => ({ path: 'loadPlan/scenarios/0', label, stem: '' });
const entryAt = (label: string) => ({ path: 'selections/0/entries/0', label, stem: '' });
const definition = (ran: Ran): Member => [ran.source, ran.definition];

function mixOf(build: Build, requestIds: readonly Map<string, string>[], source: number, id: string) {
  const selection = build.suites[source]!.selections.find((item) => item.scenarioId === id);
  return new Map(
    (selection?.entries ?? []).map((entry) => {
      const requestId = requestIds[source]!.get(entry.requestId) ?? entry.requestId;
      return [requestId, { ...entry, requestId }] as const;
    }),
  );
}
/**
 * Two copies can share a scenario when its settings can be one and every request both of them have is in both mixes
 * or in neither: an entry of a mix cannot be limited to some environments by itself.
 */
function fits(build: Build, requestIds: readonly Map<string, string>[], group: readonly Ran[], next: Ran): boolean {
  if ('failed' in merge(asking(build), [definition(group[0]!), definition(next)], at(''), null)) return false;
  const has = (source: number) => new Set(requestIds[source]!.values());
  const own = has(next.source);
  return group.every((other) => {
    const theirs = has(other.source);
    const shared = [...new Set([...other.entries.keys(), ...next.entries.keys()])].filter(
      (id) => own.has(id) && theirs.has(id),
    );
    return shared.every((id) => {
      const [left, right] = [other.entries.get(id), next.entries.get(id)];
      if (!left || !right) return false;
      const pair: Member[] = [
        [other.source, left],
        [next.source, right],
      ];
      return !('failed' in merge(asking(build), pair, entryAt(''), null));
    });
  });
}
/** Every request any of the group's mixes has; each runs only where its request does. */
function mix(build: Build, group: readonly Ran[], name: string): unknown[] {
  const ids = [...new Set(group.flatMap((ran) => [...ran.entries.keys()]))];
  if (ids.length > LIMIT) {
    build.report.problem('too_large', '/selections', `Scenario ${name} would mix more than ${LIMIT} requests`);
    return [];
  }
  return ids.flatMap((id) => {
    const members = group.flatMap((ran): Member[] => {
      const entry = ran.entries.get(id);
      return entry ? [[ran.source, entry]] : [];
    });
    const merged = merge(making(build), members, entryAt(`scenario ${name}: ${id}`), null);
    return 'failed' in merged ? [] : [merged.value];
  });
}
function addVariant(
  build: Build,
  placed: Placed,
  slot: Slot<Scenario>,
  variant: { id: string; group: Ran[]; groups: number },
): void {
  const { id, group, groups } = variant;
  const sources = group.map((ran) => ran.source);
  const name = group[0]!.definition.name as string;
  const merged = merge(making(build), group.map(definition), at(`scenario ${name}`), null);
  if ('failed' in merged) return;
  placed.scenarios.push({ id, ...(merged.value as object) });
  placed.selections.push({ scenarioId: id, entries: mix(build, group, name) });
  for (const source of sources) placed.ids[source]!.set(slot.members.get(source)!.id, id);
  if (sources.length === build.suites.length) return;
  const environments = build.report.environmentIds(sources);
  placed.only.push({ id, environments });
  const reason = reasonOf(build, groups, sources.length);
  build.report.difference({ handled: 'only', field: `scenario ${name}`, name, reason, environments });
}
export function combineScenarios(build: Build, requestIds: readonly Map<string, string>[]): Placed {
  const named = build.suites.map((suite) =>
    suite.loadPlan.scenarios.map((item): Named<Scenario> => ({ id: item.id, name: item.name, item })),
  );
  const { slots, ambiguous } = align(named, LIMIT + 1);
  cannotMatch(build, 'scenario', ambiguous);
  const placed: Placed = { scenarios: [], selections: [], only: [], ids: build.suites.map(() => new Map()) };
  const taken = new Set(slots.map((slot) => slot.id));
  for (const slot of slots) {
    const ran = [...slot.members].map(([source, { item }]): Ran => ({
      source,
      definition: without(item, 'id'),
      entries: mixOf(build, requestIds, source, item.id),
    }));
    const groups = grouped(ran, (group, next) => fits(build, requestIds, group, next));
    for (const [index, group] of groups.entries()) {
      if (placed.scenarios.length >= LIMIT) {
        build.report.problem('too_large', '/scenarios', `The combined suite would need more than ${LIMIT} scenarios`);
        return placed;
      }
      const id = index === 0 ? slot.id : variantId(build, slot.id, group[0]!.source, taken);
      taken.add(id);
      addVariant(build, placed, slot, { id, group, groups: groups.length });
    }
  }
  return placed;
}
