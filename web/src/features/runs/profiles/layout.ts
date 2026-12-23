import type { RunRecording } from '@beetle/contracts/api';

export type Flame = NonNullable<NonNullable<RunRecording['summary']>['flame']>;
export interface Box {
  readonly index: number;
  readonly depth: number;
  /** Where the frame starts, in the units of the root's total. */
  readonly start: number;
  readonly total: number;
  readonly self: number;
  readonly fn: Flame['functions'][number];
  readonly parent: number | null;
}

/** Places every frame: children side by side from their parent's start. */
export function layout(flame: Flame): Box[] {
  const next: number[] = [0];
  const open: number[] = [];
  return flame.frames.map((frame, index) => {
    const start = next[frame.depth] ?? 0;
    next[frame.depth] = start + frame.total;
    next[frame.depth + 1] = start;
    open[frame.depth] = index;
    const fn = flame.functions[frame.fn] ?? { name: '?', url: '', line: 0 };
    const parent = frame.depth === 0 ? null : (open[frame.depth - 1] ?? null);
    return { index, depth: frame.depth, start, total: frame.total, self: frame.self, fn, parent };
  });
}

/** A focused frame shows its ancestors at full width and its own subtree to scale. */
export function view(boxes: readonly Box[], focus: number) {
  const chosen = boxes[focus] ?? boxes[0];
  if (!chosen) return [];
  const ancestors = new Set<number>();
  for (let at = chosen.parent; at !== null; at = boxes[at]?.parent ?? null) ancestors.add(at);
  const end = chosen.start + chosen.total;
  const inside = (box: Box) => box.depth >= chosen.depth && box.start >= chosen.start && box.start + box.total <= end;
  return boxes.flatMap((box) => {
    if (ancestors.has(box.index)) return [{ box, left: 0, width: 1 }];
    if (!inside(box)) return [];
    return [{ box, left: (box.start - chosen.start) / chosen.total, width: box.total / chosen.total }];
  });
}

export type Shown = ReturnType<typeof view>[number];

/** Arrow keys: up to the caller, down to the first callee, left and right along the row. */
export function neighbour(shown: readonly Shown[], at: number, key: string): number | null {
  const here = shown.find((item) => item.box.index === at);
  if (!here) return null;
  if (key === 'ArrowUp') return here.box.parent;
  if (key === 'ArrowDown') return shown.find((item) => item.box.parent === at)?.box.index ?? null;
  if (key === 'ArrowLeft') return beside(shown, here, -1);
  return key === 'ArrowRight' ? beside(shown, here, 1) : null;
}

function beside(shown: readonly Shown[], here: Shown, step: number): number | null {
  const row = shown.filter((item) => item.box.depth === here.box.depth);
  return row[row.indexOf(here) + step]?.box.index ?? null;
}

export function origin(url: string): 'service' | 'dependency' | 'runtime' {
  if (url === '' || url.startsWith('node:')) return 'runtime';
  return url.includes('/node_modules/') ? 'dependency' : 'service';
}
