import { VALUE_CHARACTERS, VALUE_LIMIT, VALUE_NAME } from '../env-text.js';
import { hasControl } from '../address.js';
import { hasLoneSurrogate } from '../types.js';

/** A text a `NAME=value` line keeps exactly: no braces, control characters or space around it. */
export const usableValue = (value: string): boolean =>
  value.length <= VALUE_CHARACTERS &&
  value === value.trim() &&
  !/[{}]/.test(value) &&
  !hasControl(value) &&
  !hasLoneSurrogate(value);

export interface Variable {
  readonly name: string;
  /** By source. A source that does not run what uses it has none. */
  readonly values: ReadonlyMap<number, string>;
  readonly field: string;
}
const stemName = (stem: string): string => {
  const words = stem
    .replace(/([a-z0-9])([A-Z][a-z])/g, '$1_$2')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^[_0-9]+|_+$/g, '')
    .slice(0, 56);
  return VALUE_NAME.test(words) ? words : 'VALUE';
};
/** The variables a combination introduces: one for each kind of field and set of values. */
export class Variables {
  private readonly made = new Map<string, Variable>();
  private readonly taken: Set<string>;
  private readonly counts = new Map<number, number>();
  /** More than one environment's values can hold were needed. */
  overflow = false;
  constructor(reserved: ReadonlySet<string>) {
    this.taken = new Set(reserved);
  }
  get all(): Variable[] {
    return [...this.made.values()];
  }
  /** The name standing for these values, made on first use. */
  use(stem: string, values: ReadonlyMap<number, string>, field: string): string {
    const base = stemName(stem);
    const key = JSON.stringify([base, [...values].sort(([left], [right]) => left - right)]);
    const found = this.made.get(key);
    if (found) return found.name;
    if ([...values.keys()].some((source) => (this.counts.get(source) ?? 0) >= VALUE_LIMIT)) {
      this.overflow = true;
      return base;
    }
    let name = base;
    for (let index = 2; this.taken.has(name); index++) name = `${base}_${index}`;
    this.taken.add(name);
    for (const source of values.keys()) this.counts.set(source, (this.counts.get(source) ?? 0) + 1);
    this.made.set(key, { name, values, field });
    return name;
  }
  /** One source's `.env` text, in the order the variables were made. */
  text(source: number): string {
    return this.all
      .flatMap(({ name, values }) => (values.has(source) ? [`${name}=${values.get(source)!}`] : []))
      .join('\n');
  }
}
