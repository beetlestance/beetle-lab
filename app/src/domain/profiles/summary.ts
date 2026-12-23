import { expect, PROFILE_LIMITS } from './frames.js';
import type { ProfileFunction } from './frames.js';

export interface TreeNode {
  readonly fn: ProfileFunction;
  self: number;
  readonly children: TreeNode[];
}

/**
 * Adds each node to its function's own and total value. A function already on the stack adds no
 * total again, so recursion counts once. Iterative: the tree comes from outside.
 */
export function accumulate(root: TreeNode): ReadonlyMap<TreeNode, number> {
  const onStack = new Set<ProfileFunction>();
  const totals = new Map<TreeNode, number>();
  const stack: { node: TreeNode; next: number; outer: boolean }[] = [];
  const enter = (node: TreeNode) => {
    expect(stack.length < PROFILE_LIMITS.depth, 'limit');
    const outer = !onStack.has(node.fn);
    onStack.add(node.fn);
    stack.push({ node, next: 0, outer });
  };
  enter(root);
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    const child = frame.node.children[frame.next++];
    if (child) {
      enter(child);
      continue;
    }
    stack.pop();
    const { node, outer } = frame;
    const total = node.children.reduce((sum, item) => sum + totals.get(item)!, node.self);
    totals.set(node, total);
    node.fn.self += node.self;
    if (outer) {
      node.fn.total += total;
      onStack.delete(node.fn);
    }
  }
  return totals;
}

/** The leading functions by own value and by total, without the profiler's own root and idle. */
export function leading(functions: readonly ProfileFunction[]): ProfileFunction[] {
  const shown = functions.filter((item) => item.total > 0 && !(item.url === '' && HIDDEN.has(item.name)));
  const top = (key: 'self' | 'total') => [...shown].sort((a, b) => b[key] - a[key]).slice(0, PROFILE_LIMITS.listed);
  return [...new Set([...top('self').filter((item) => item.self > 0), ...top('total')])].sort(
    (a, b) => b.self - a.self || b.total - a.total,
  );
}
const HIDDEN = new Set(['(root)', '(idle)']);
