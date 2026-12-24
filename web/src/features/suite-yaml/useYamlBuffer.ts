import { useState } from 'react';
import type { Problem } from '../suite-editor/model.js';
import type { LineError } from './source.js';

export type YamlText = {
  text: string;
  /** How the draft reads when this text was last taken in; a later change elsewhere replaces the text. */
  canonical: string;
  errors: LineError[];
  comments: boolean;
};
export type Locate = (path: string) => number | undefined;

/**
 * The YAML as typed. It belongs to the editor, not to the view, so switching views keeps it; while it has errors it is
 * not in the draft, and saving waits for it.
 */
export function useYamlBuffer() {
  const [value, setValue] = useState<YamlText | null>(null);
  const [target, setTarget] = useState<{ path: string } | null>(null);
  const [locate, setLocator] = useState<{ find: Locate } | null>(null);
  const first = value?.errors[0];
  const problems: Problem[] = first
    ? [{ path: '', message: `The YAML has an error on line ${first.line}. Fix it before saving.` }]
    : [];
  return {
    value,
    set: setValue,
    invalid: !!first,
    dirty: !!first,
    problems,
    /** A problem's place to select once the view shows it. */
    target,
    goTo: (path: string) => setTarget({ path }),
    reached: () => setTarget(null),
    locate: locate?.find ?? null,
    setLocate: (find: Locate | null) => setLocator(find ? { find } : null),
    discard: () => setValue(null),
  };
}
export type YamlBuffer = ReturnType<typeof useYamlBuffer>;
