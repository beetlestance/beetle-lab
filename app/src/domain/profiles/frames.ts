/** Profiles are the target's text: every field is checked and every string is cut. */
export const PROFILE_LIMITS = Object.freeze({
  nodes: 200_000,
  samples: 2_000_000,
  depth: 2048,
  nameLength: 200,
  urlLength: 300,
  /** Functions listed by own value, and again by total. */
  listed: 50,
  /** Frames of a flame graph, how deep it goes, and the smallest share of the whole drawn. */
  frames: 1500,
  frameDepth: 128,
  frameShare: 0.002,
  /** pprof only: the file unzipped, its tables, one sample's stack and all stacks together. */
  unzippedBytes: 32 * 1_048_576,
  strings: 200_000,
  locations: 200_000,
  stacks: 500_000,
  sampleTypes: 16,
  stack: 1024,
  inlined: 128,
  stackFrames: 5_000_000,
});

export class ProfileError extends Error {
  constructor(readonly reason: 'limit' | 'malformed') {
    super(reason);
    this.name = 'ProfileError';
  }
}
export function expect(condition: boolean, reason: 'limit' | 'malformed' = 'malformed'): asserts condition {
  if (!condition) throw new ProfileError(reason);
}
export function record(value: unknown): Record<string, unknown> {
  expect(typeof value === 'object' && value !== null && !Array.isArray(value));
  return value as Record<string, unknown>;
}
export function list(value: unknown, maximum: number): readonly unknown[] {
  expect(Array.isArray(value));
  expect(value.length <= maximum, 'limit');
  return value;
}
export function count(value: unknown): number {
  expect(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER);
  return Math.round(value);
}

export interface ProfileFunction {
  readonly name: string;
  readonly url: string;
  /** One-based; 0 when the runtime gives no line. */
  readonly line: number;
  self: number;
  total: number;
}

/** Sums of the file's numbers can leave the safe range though each number is inside it. */
export function safe(value: number): number {
  expect(Number.isSafeInteger(value));
  return value;
}

/** One entry per function, however many places in the call tree it appears. */
export class Functions {
  private readonly byKey = new Map<string, ProfileFunction>();
  at(callFrame: unknown): ProfileFunction {
    const frame = record(callFrame);
    expect(typeof frame.functionName === 'string' && typeof frame.url === 'string');
    const name = frame.functionName.slice(0, PROFILE_LIMITS.nameLength) || '(anonymous)';
    const url = frame.url.slice(0, PROFILE_LIMITS.urlLength);
    const line = typeof frame.lineNumber === 'number' && frame.lineNumber >= 0 ? safe(count(frame.lineNumber) + 1) : 0;
    const column = typeof frame.columnNumber === 'number' ? frame.columnNumber : -1;
    return this.of(name, url, line, column);
  }
  /** The function with these, already cut, strings and line. */
  of(name: string, url: string, line: number, column = -1): ProfileFunction {
    const key = `${name}\n${url}\n${line}\n${column}`;
    let entry = this.byKey.get(key);
    if (!entry) this.byKey.set(key, (entry = { name, url, line, self: 0, total: 0 }));
    return entry;
  }
  all(): ProfileFunction[] {
    return [...this.byKey.values()];
  }
}

export interface ProfileSummary {
  /** CPU time in microseconds, or memory still held in bytes. */
  readonly unit: 'microseconds' | 'bytes';
  readonly total: number;
  /** Time with no JavaScript running; 0 for memory. */
  readonly idle: number;
  readonly samples: number;
  readonly nodes: number;
  readonly functions: readonly ProfileFunction[];
  readonly flame: ProfileFlame;
}

/**
 * The call tree, pruned, in depth-first order: a frame's parent is the nearest frame before it
 * with a smaller depth. `fn` indexes `functions`.
 */
export interface ProfileFlame {
  readonly functions: readonly { readonly name: string; readonly url: string; readonly line: number }[];
  readonly frames: readonly { readonly depth: number; readonly fn: number; self: number; total: number }[];
}
