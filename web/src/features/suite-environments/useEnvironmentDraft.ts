import { useState } from 'react';
import { envProblems } from '../environments/envText.js';
import { draftOf, partOf, prunedDraft, stranded } from './part.js';
import type { Part, PartDraft } from './part.js';
import type { Config } from '../suites/draft.js';

const same = (left: PartDraft, right: PartDraft) => JSON.stringify(left) === JSON.stringify(right);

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
