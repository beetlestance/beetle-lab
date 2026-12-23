/**
 * Go's profiles: `profile.proto`, already unzipped. CPU is read from the `cpu/nanoseconds` value
 * and memory from `inuse_space/bytes`, what is still held, never `alloc_space`.
 */
import { expect, Functions, PROFILE_LIMITS, safe } from './frames.js';
import type { ProfileFunction, ProfileSummary } from './frames.js';
import { flameGraph } from './flame.js';
import { accumulate, leading } from './summary.js';
import type { TreeNode } from './summary.js';
import { locations, sections, strings, valueTypes } from './pprof-tables.js';
import { fields, numbers } from './pprof-wire.js';
import type { Span } from './pprof-wire.js';

interface Node extends TreeNode {
  readonly children: Node[];
  byFunction?: Map<ProfileFunction, Node>;
}
type Kind = 'cpuProfile' | 'memoryProfile';
const WANTED: Readonly<Record<Kind, string>> = { cpuProfile: 'cpu/nanoseconds', memoryProfile: 'inuse_space/bytes' };

/** The call tree built from stacks: one node for each distinct path from the root. */
class Tree {
  nodes = 1;
  private frames = 0;
  constructor(readonly root: Node) {}
  add(stack: readonly (readonly ProfileFunction[])[], value: number): void {
    let node = this.root;
    // A sample lists its locations leaf first.
    for (let index = stack.length - 1; index >= 0; index--) for (const fn of stack[index]!) node = this.child(node, fn);
    node.self += value;
  }
  private child(parent: Node, fn: ProfileFunction): Node {
    expect(++this.frames <= PROFILE_LIMITS.stackFrames, 'limit');
    parent.byFunction ??= new Map();
    let node = parent.byFunction.get(fn);
    if (!node) {
      expect(++this.nodes <= PROFILE_LIMITS.nodes, 'limit');
      node = { fn, self: 0, children: [] };
      parent.byFunction.set(fn, node);
      parent.children.push(node);
    }
    return node;
  }
}

/** Which of each sample's values to read, and which counts the samples (-1: none does). */
function columns(kind: Kind, types: readonly string[]) {
  const value = types.indexOf(WANTED[kind]);
  expect(value >= 0);
  return { value, counted: kind === 'cpuProfile' ? types.indexOf('samples/count') : -1, width: types.length };
}

function sample(bytes: Uint8Array, span: Span) {
  const stack: number[] = [];
  const values: number[] = [];
  fields(bytes, span, (item) => {
    if (item.field === 1) numbers(bytes, item, stack, PROFILE_LIMITS.stack);
    else if (item.field === 2) numbers(bytes, item, values, PROFILE_LIMITS.sampleTypes);
  });
  return { stack, values };
}

function read(bytes: Uint8Array, kind: Kind, known: Functions, root: Node) {
  const found = sections(bytes);
  const text = strings(bytes, found.strings);
  const column = columns(kind, valueTypes(bytes, found.types, text));
  const at = locations(bytes, found, text, known);
  const tree = new Tree(root);
  let total = 0;
  let samples = 0;
  for (const span of found.samples) {
    const { stack, values } = sample(bytes, span);
    expect(values.length === column.width);
    const value = values[column.value]!;
    total += value;
    samples += column.counted < 0 ? 1 : values[column.counted]!;
    const frames = stack.map((id) => {
      const functions = at.get(id);
      expect(functions !== undefined);
      return functions;
    });
    // A heap profile also lists what has since been freed, holding nothing now.
    if (value > 0) tree.add(frames, kind === 'cpuProfile' ? value / 1000 : value);
  }
  return { tree, total: safe(total), samples: safe(samples) };
}

export function summarizePprof(kind: Kind, bytes: Uint8Array): ProfileSummary {
  const known = new Functions();
  const root: Node = { fn: known.of('(root)', '', 0), self: 0, children: [] };
  const { tree, total, samples } = read(bytes, kind, known, root);
  const totals = accumulate(tree.root);
  const cpu = kind === 'cpuProfile';
  return {
    unit: cpu ? 'microseconds' : 'bytes',
    total: cpu ? Math.round(total / 1000) : total,
    // Only running goroutines are sampled, so a Go profile has no idle time to report.
    idle: 0,
    samples,
    nodes: tree.nodes,
    flame: flameGraph(tree.root, totals),
    functions: leading(known.all()).map((item) => ({
      ...item,
      self: Math.round(item.self),
      total: Math.round(item.total),
    })),
  };
}
