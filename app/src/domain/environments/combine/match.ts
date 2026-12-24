/** Something a configuration lists, and the two things it may be recognised by. */
export interface Named<T> {
  readonly id: string;
  /** Null when only the identifier counts. */
  readonly name: string | null;
  readonly item: T;
}
export interface Slot<T> {
  /** The identifier the combined suite gives it: the first source's to have it, unless another slot took that. */
  readonly id: string;
  readonly members: Map<number, Named<T>>;
}
export interface Alignment<T> {
  readonly slots: Slot<T>[];
  /** For each source, the combined identifier of each of its own. */
  readonly ids: Map<string, string>[];
  readonly ambiguous: { readonly source: number; readonly label: string }[];
}
export function freeId(wanted: string, taken: ReadonlySet<string>): string {
  if (!taken.has(wanted)) return wanted;
  for (let index = 2; ; index++) {
    const next = `${wanted.slice(0, 60)}_${index}`;
    if (!taken.has(next)) return next;
  }
}
interface Pass<T> {
  readonly source: number;
  /** Items of this source still without a slot, in order. */
  readonly open: Set<Named<T>>;
  readonly slots: Slot<T>[];
  readonly found: Map<Named<T>, Slot<T>>;
  readonly taken: Set<Slot<T>>;
  readonly names: ReadonlyMap<string, number>;
}
const has = <T>(slot: Slot<T>, key: 'id' | 'name', value: string | null): boolean =>
  value !== null && [...slot.members.values()].some((member) => member[key] === value);
const candidates = <T>(pass: Pass<T>, key: 'id' | 'name', value: string | null): Slot<T>[] =>
  pass.slots.filter((slot) => !pass.taken.has(slot) && has(slot, key, value));
function take<T>(pass: Pass<T>, item: Named<T>, slot: Slot<T>): void {
  pass.found.set(item, slot);
  pass.taken.add(slot);
  pass.open.delete(item);
}
/** Same identifier and same name: nothing to decide. */
function exact<T>(pass: Pass<T>, item: Named<T>): void {
  const same = candidates(pass, 'id', item.id).filter((slot) => item.name === null || has(slot, 'name', item.name));
  if (same.length === 1) take(pass, item, same[0]!);
}
/** By identifier, unless the name points somewhere else. Returns false when which one is meant cannot be told. */
function byId<T>(pass: Pass<T>, item: Named<T>): boolean {
  const same = candidates(pass, 'id', item.id);
  if (!same.length) return true;
  const named = candidates(pass, 'name', item.name);
  if (same.length > 1 || named.some((slot) => slot !== same[0])) return false;
  take(pass, item, same[0]!);
  return true;
}
/** By a name only one thing has, on both sides. */
function byName<T>(pass: Pass<T>, item: Named<T>): boolean {
  const named = candidates(pass, 'name', item.name);
  if (!named.length) return true;
  if (named.length > 1 || pass.names.get(item.name!)! > 1) return false;
  take(pass, item, named[0]!);
  return true;
}
function counted<T>(items: readonly Named<T>[]): Map<string, number> {
  const names = new Map<string, number>();
  for (const { name } of items) if (name !== null) names.set(name, (names.get(name) ?? 0) + 1);
  return names;
}
function matchSource<T>(result: Alignment<T>, items: readonly Named<T>[], source: number, limit: number): void {
  const pass: Pass<T> = {
    source,
    open: new Set(items),
    slots: result.slots,
    found: new Map(),
    taken: new Set(),
    names: counted(items),
  };
  for (const item of pass.open) exact(pass, item);
  for (const step of [byId, byName])
    for (const item of pass.open)
      if (!step(pass, item)) {
        result.ambiguous.push({ source, label: item.name ?? item.id });
        pass.open.delete(item);
      }
  place(result, items, pass, limit);
}
/** Each item goes into its slot, or a new one while there is room. */
function place<T>(result: Alignment<T>, items: readonly Named<T>[], pass: Pass<T>, limit: number): void {
  const used = new Set(result.slots.map((slot) => slot.id));
  for (const item of items) {
    let slot = pass.found.get(item);
    if (!slot && pass.open.has(item) && result.slots.length < limit) {
      slot = { id: freeId(item.id, used), members: new Map() };
      used.add(slot.id);
      result.slots.push(slot);
    }
    if (!slot) continue;
    slot.members.set(pass.source, item);
    result.ids[pass.source]!.set(item.id, slot.id);
  }
}
/**
 * The same things across the sources: by identifier, then by a unique name. An item that could be either of two is
 * reported and never guessed. At most `limit` slots are made.
 */
export function align<T>(lists: readonly (readonly Named<T>[])[], limit: number): Alignment<T> {
  const result: Alignment<T> = { slots: [], ids: lists.map(() => new Map()), ambiguous: [] };
  lists.forEach((items, source) => matchSource(result, items, source, limit));
  return result;
}
