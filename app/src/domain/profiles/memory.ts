import { count, expect, Functions, list, PROFILE_LIMITS, record, safe } from './frames.js';
import type { ProfileSummary } from './frames.js';
import { accumulate, leading } from './summary.js';
import type { TreeNode } from './summary.js';
import { flameGraph } from './flame.js';

/** A sampling heap profile is a nested tree; it is read with an explicit stack. */
export function summarizeMemory(input: unknown): ProfileSummary {
  const functions = new Functions();
  let nodes = 0;
  let total = 0;
  const read = (value: Record<string, unknown>): TreeNode => {
    expect(++nodes <= PROFILE_LIMITS.nodes, 'limit');
    const self = count(value.selfSize);
    total += self;
    return { fn: functions.at(value.callFrame), self, children: [] };
  };
  const head = record(record(input).head);
  const root = read(head);
  const pending: [TreeNode, Record<string, unknown>][] = [[root, head]];
  while (pending.length > 0) {
    const [node, value] = pending.pop()!;
    for (const item of list(value.children ?? [], PROFILE_LIMITS.nodes)) {
      const child = record(item);
      const next = read(child);
      node.children.push(next);
      pending.push([next, child]);
    }
  }
  const totals = accumulate(root);
  const samples = (input as { samples?: unknown }).samples;
  return {
    unit: 'bytes',
    total: safe(total),
    idle: 0,
    samples: Array.isArray(samples) ? Math.min(samples.length, PROFILE_LIMITS.samples) : 0,
    nodes,
    flame: flameGraph(root, totals),
    functions: leading(functions.all()).map((item) => ({ ...item })),
  };
}
