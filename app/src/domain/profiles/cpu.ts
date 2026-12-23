import { count, expect, Functions, list, PROFILE_LIMITS, record, safe } from './frames.js';
import type { ProfileSummary } from './frames.js';
import { accumulate, leading } from './summary.js';
import type { TreeNode } from './summary.js';
import { flameGraph } from './flame.js';

interface Indexed extends TreeNode {
  parented: boolean;
}

function nodes(input: unknown, functions: Functions) {
  const byId = new Map<number, Indexed>();
  const links: (readonly unknown[])[] = [];
  const raw = list(input, PROFILE_LIMITS.nodes);
  expect(raw.length > 0);
  const order = raw.map((item) => {
    const value = record(item);
    const id = count(value.id);
    expect(!byId.has(id));
    const node: Indexed = { fn: functions.at(value.callFrame), self: 0, children: [], parented: false };
    byId.set(id, node);
    links.push(value.children === undefined ? [] : list(value.children, PROFILE_LIMITS.nodes));
    return node;
  });
  // Every node has at most one parent, so the walk from the root ends.
  order.forEach((node, index) => {
    for (const id of links[index]!) {
      const child = byId.get(count(id));
      expect(child !== undefined && !child.parented && child !== order[0]);
      child.parented = true;
      node.children.push(child);
    }
  });
  return { byId, root: order[0]! };
}

/** Each sample lasts until the next one; the last takes the average. */
function sampled(profile: Record<string, unknown>, byId: ReadonlyMap<number, Indexed>): number {
  const samples = list(profile.samples, PROFILE_LIMITS.samples);
  const deltas = list(profile.timeDeltas, PROFILE_LIMITS.samples);
  expect(samples.length === deltas.length);
  let measured = 0;
  const delta = (index: number) => {
    const value = deltas[index];
    expect(typeof value === 'number' && Number.isFinite(value));
    return Math.max(0, value);
  };
  for (let index = 0; index < samples.length; index++) {
    const node = byId.get(samples[index] as number);
    expect(node !== undefined);
    const time = index + 1 < samples.length ? delta(index + 1) : measured / Math.max(1, index);
    node.self += time;
    measured += time;
  }
  return samples.length;
}

export function summarizeCpu(input: unknown): ProfileSummary {
  const profile = record(input);
  const functions = new Functions();
  const tree = nodes(profile.nodes, functions);
  const samples = sampled(profile, tree.byId);
  const totals = accumulate(tree.root);
  const all = functions.all();
  // Every other figure of the reply is a part of this one, so it bounds them all.
  const total = safe(Math.round(all.reduce((sum, item) => sum + item.self, 0)));
  const idle = all.filter((item) => item.url === '' && item.name === '(idle)');
  return {
    unit: 'microseconds',
    total,
    idle: Math.round(idle.reduce((sum, item) => sum + item.self, 0)),
    samples,
    nodes: tree.byId.size,
    flame: flameGraph(tree.root, totals),
    functions: leading(all).map((item) => ({ ...item, self: Math.round(item.self), total: Math.round(item.total) })),
  };
}
