import { useState } from 'react';
import { envProblems } from '../environments/envText.js';
import { draftOf, partOf, prunedDraft, stranded } from './part.js';
import type { Part, PartDraft } from './part.js';
import type { Config } from '../suites/draft.js';

/** The order `only` is written in says nothing, and YAML and the ticks write it differently. */
const inOrder = (_: string, value: unknown): unknown => {
  if (Array.isArray(value)) {
    const items = value as (string | { id?: string })[];
    if (items.every((item) => typeof item === 'string')) return [...items].sort();
    if (items.every((item) => typeof item === 'object' && !!item.id))
      return [...(items as { id: string }[])].sort((a, b) => a.id.localeCompare(b.id));
    return value;
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
};
const same = (left: PartDraft, right: PartDraft) => JSON.stringify(left, inOrder) === JSON.stringify(right, inOrder);

/** The environment part of the revision being edited, beside the shared configuration text. */
export function useEnvironmentDraft(initial: Part | undefined, config: () => Config | null) {
  const [baseline, setBaseline] = useState(() => draftOf(initial));
  const [value, setValue] = useState(baseline);
  const dirty = !same(value, baseline);
  const shared = config();
  const values = value.environments.flatMap((entry) => envProblems(entry.values))[0];
  return {
    value,
    change: setValue,
    dirty,
    problem: values ? `Environment values. ${values}` : shared ? stranded(shared, value) : '',
    /**
     * The `environments` field of a save: the part, `null` to remove one, or nothing for a suite that never had one.
     */
    body(current: Config): { environments?: Part | null } {
      const pruned = prunedDraft(current, value);
      setValue(pruned);
      const next = partOf(pruned);
      if (next) return { environments: next };
      return partOf(baseline) ? { environments: null } : {};
    },
    acknowledge: (saved: PartDraft) => setBaseline(saved),
    discard: () => setValue(baseline),
  };
}
export type EnvironmentDraft = ReturnType<typeof useEnvironmentDraft>;
