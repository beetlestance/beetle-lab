import { useState } from 'react';
import { draftOf, partOf, prunedDraft } from './part.js';
import type { Part, PartDraft } from './part.js';
import type { Config } from '../suites/draft.js';

const same = (left: PartDraft, right: PartDraft) => JSON.stringify(left) === JSON.stringify(right);

/** The environment part of the revision being edited, beside the shared configuration text. */
export function useEnvironmentDraft(initial: Part | undefined) {
  const [baseline, setBaseline] = useState(() => draftOf(initial));
  const [value, setValue] = useState(baseline);
  const dirty = !same(value, baseline);
  return {
    value,
    change: setValue,
    dirty,
    /** A suite with environments needs a service before it can be saved. */
    problem: value.environments.length && !value.service ? 'Choose the service this suite tests.' : '',
    /**
     * The `environments` field of a save: the part, `null` to remove one, or nothing for a suite that never had one.
     */
    body(config: Config): { environments?: Part | null } {
      const pruned = prunedDraft(config, value);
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
