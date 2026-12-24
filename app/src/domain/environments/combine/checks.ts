import { align } from './match.js';
import type { Named } from './match.js';
import type { Report } from './report.js';
import type { Item } from './shape.js';

/** How an assertion is recognised when its identifier differs. */
const signature = (check: Item): string => JSON.stringify([check.kind, check.name, check.path]);
export interface AlignedChecks {
  /** Each owner's assertions under the combined identifiers, in one order; undefined where there is no owner. */
  readonly lists: (Item[] | undefined)[];
  /** For each source, the combined identifier of each of its assertions. */
  readonly ids: Map<string, string>[];
}
/** The assertions of one request, or of the readiness probe, under one set of identifiers. */
export function alignChecks(report: Report, owners: readonly (Item[] | undefined)[], where: string): AlignedChecks {
  const named = owners.map((list) =>
    (list ?? []).map((item): Named<Item> => ({ id: item.id, name: signature(item), item })),
  );
  const { slots, ids, ambiguous } = align(named, 64);
  for (const { source } of ambiguous)
    report.problem(
      'ambiguous',
      where,
      `${where}: an assertion of ${report.names([source])} could be either of two; give the same ones the same id`,
    );
  const lists = owners.map((list, source) => {
    if (!list) return undefined;
    return slots.flatMap((slot) => {
      const member = slot.members.get(source);
      return member ? [{ ...member.item, id: slot.id }] : [];
    });
  });
  return { lists, ids };
}
