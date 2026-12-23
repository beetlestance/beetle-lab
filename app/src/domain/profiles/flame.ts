import { PROFILE_LIMITS } from './frames.js';
import type { ProfileFlame, ProfileFunction } from './frames.js';
import type { TreeNode } from './summary.js';

type Totals = ReadonlyMap<TreeNode, number>;

/** Idle time is not work: it is left out of the graph and of the root that holds it. */
const idle = (node: TreeNode) => node.fn.url === '' && node.fn.name === '(idle)';

/** Every frame's total, largest first; a child is never larger than its parent. */
function cut(root: TreeNode, totals: Totals, whole: number): number {
  const sizes: number[] = [];
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (idle(node)) continue;
    sizes.push(totals.get(node)!);
    // One at a time: a node can have more children than a call takes arguments.
    for (const child of node.children) pending.push(child);
  }
  sizes.sort((a, b) => b - a);
  const next = sizes[PROFILE_LIMITS.frames] ?? 0;
  // Above the first size that does not fit, so what is kept stays a connected tree.
  return Math.max(whole * PROFILE_LIMITS.frameShare, next > 0 ? next + 0.5 : 0);
}

/** The call tree as the page draws it. Iterative: the tree comes from outside. */
export function flameGraph(root: TreeNode, totals: Totals): ProfileFlame {
  const idleTime = root.children.filter(idle).reduce((sum, node) => sum + totals.get(node)!, 0);
  const whole = totals.get(root)! - idleTime;
  const least = cut(root, totals, whole);
  const index = new Map<ProfileFunction, number>();
  const functions: ProfileFlame['functions'][number][] = [];
  const frames: ProfileFlame['frames'][number][] = [];
  const stack = whole > 0 ? [{ node: root, depth: 0, total: whole }] : [];
  while (stack.length > 0 && frames.length < PROFILE_LIMITS.frames) {
    const { node, depth, total } = stack.pop()!;
    let fn = index.get(node.fn);
    if (fn === undefined) {
      index.set(node.fn, (fn = functions.length));
      functions.push({ name: node.fn.name, url: node.fn.url, line: node.fn.line });
    }
    frames.push({ depth, fn, self: Math.round(node.self), total: Math.round(total) });
    if (depth + 1 >= PROFILE_LIMITS.frameDepth) continue;
    const children = node.children
      .filter((child) => !idle(child))
      .map((child) => ({ node: child, depth: depth + 1, total: totals.get(child)! }))
      .filter((child) => child.total > 0 && child.total >= least)
      // Smallest first onto the stack, so the largest is drawn first.
      .sort((a, b) => a.total - b.total);
    stack.push(...children);
  }
  return { functions, frames };
}
