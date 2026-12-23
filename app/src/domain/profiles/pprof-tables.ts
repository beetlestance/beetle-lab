/** The tables a pprof sample points into: strings, functions and locations. */
import { expect, PROFILE_LIMITS } from './frames.js';
import type { Functions, ProfileFunction } from './frames.js';
import { address, fields, number } from './pprof-wire.js';
import type { Field, Span } from './pprof-wire.js';

export interface Sections {
  readonly types: Span[];
  readonly samples: Span[];
  readonly locations: Span[];
  readonly functions: Span[];
  readonly strings: Span[];
}

/** Where each table's entries are. The string table usually comes last, so this is a first pass. */
export function sections(bytes: Uint8Array): Sections {
  const found: Sections = { types: [], samples: [], locations: [], functions: [], strings: [] };
  const lists: Readonly<Record<number, [Span[], number]>> = {
    1: [found.types, PROFILE_LIMITS.sampleTypes],
    2: [found.samples, PROFILE_LIMITS.stacks],
    4: [found.locations, PROFILE_LIMITS.locations],
    5: [found.functions, PROFILE_LIMITS.nodes],
    6: [found.strings, PROFILE_LIMITS.strings],
  };
  fields(bytes, { start: 0, end: bytes.length }, (item) => {
    const known = lists[item.field];
    if (!known) return;
    const [list, maximum] = known;
    expect(item.wire === 2);
    expect(list.length < maximum, 'limit');
    list.push({ start: item.start, end: item.end });
  });
  return found;
}

/** Strings are decoded only when used, and cut before they are kept. */
export type Strings = (index: number) => string;
export function strings(bytes: Uint8Array, spans: readonly Span[]): Strings {
  expect(spans.length > 0 && spans[0]!.start === spans[0]!.end);
  const decoder = new TextDecoder();
  return (index) => {
    const span = spans[index];
    expect(span !== undefined);
    // Four bytes hold any character, so this is never shorter than the cut that follows.
    const end = Math.min(span.end, span.start + PROFILE_LIMITS.urlLength * 4);
    return decoder.decode(bytes.subarray(span.start, end)).slice(0, PROFILE_LIMITS.urlLength);
  };
}

/** The named numbers of one message; what is absent is zero, as protobuf leaves zeros out. */
function record(bytes: Uint8Array, span: Span, wanted: readonly number[], other?: (item: Field) => void): number[] {
  const values = wanted.map(() => 0);
  fields(bytes, span, (item) => {
    const slot = wanted.indexOf(item.field);
    if (slot >= 0) values[slot] = number(item);
    else other?.(item);
  });
  return values;
}

export function valueTypes(bytes: Uint8Array, spans: readonly Span[], text: Strings): string[] {
  return spans.map((span) => {
    const [type, unit] = record(bytes, span, [1, 2]);
    return `${text(type!)}/${text(unit!)}`;
  });
}

function functionTable(bytes: Uint8Array, spans: readonly Span[], text: Strings, known: Functions) {
  const byId = new Map<number, ProfileFunction>();
  for (const span of spans) {
    const [id, name, systemName, filename, startLine] = record(bytes, span, [1, 2, 3, 4, 5]);
    expect(id! > 0 && !byId.has(id!));
    const called = (text(name!) || text(systemName!)).slice(0, PROFILE_LIMITS.nameLength);
    byId.set(id!, known.of(called || '(anonymous)', text(filename!), startLine!));
  }
  return byId;
}

/**
 * The functions at each location, the caller first. A location holds several when the compiler
 * inlined them: the file lists the innermost first and the function it was inlined into last.
 */
export function locations(bytes: Uint8Array, found: Sections, text: Strings, known: Functions) {
  const functions = functionTable(bytes, found.functions, text, known);
  const byId = new Map<number, readonly ProfileFunction[]>();
  for (const span of found.locations) {
    let id = 0;
    let at: Span | undefined;
    const lines: ProfileFunction[] = [];
    fields(bytes, span, (item) => {
      if (item.field === 1) id = number(item);
      else if (item.field === 3 && item.wire === 0) at = item;
      else if (item.field === 4) {
        expect(item.wire === 2);
        expect(lines.length < PROFILE_LIMITS.inlined, 'limit');
        const fn = functions.get(record(bytes, item, [1])[0]!);
        expect(fn !== undefined);
        lines.push(fn);
      }
    });
    expect(id > 0 && !byId.has(id));
    // Without symbols the address is all there is to name.
    if (lines.length === 0) lines.push(known.of(`0x${(at ? address(bytes, at) : 0n).toString(16)}`, '', 0));
    byId.set(id, lines.reverse());
  }
  return byId;
}
