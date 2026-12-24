import { useState } from 'react';
import type { Suite } from '@beetle/contracts/api';
import { Button } from '../../components/Button.js';
import { Checkbox } from '../../components/Fields.js';
import { CombineDialog } from './CombineDialog.js';
import './suite-combine.css';

/** The API takes at most this many copies at once. */
const MOST = 8;

/** The suites ticked in one list, in the order they were ticked. */
export function useSuiteSelection() {
  const [chosen, setChosen] = useState<Suite[]>([]);
  const has = (suite: Suite) => chosen.some((item) => item.id === suite.id);
  return {
    chosen,
    has,
    full: chosen.length >= MOST,
    toggle: (suite: Suite) =>
      setChosen(has(suite) ? chosen.filter((item) => item.id !== suite.id) : [...chosen, suite]),
    clear: () => setChosen([]),
  };
}
export type SuiteSelection = ReturnType<typeof useSuiteSelection>;

export function SelectSuite({ suite, selection }: { suite: Suite; selection: SuiteSelection }) {
  const checked = selection.has(suite);
  return (
    <Checkbox
      className="combine-tick"
      label={<span className="sr-only">Select {suite.name} to combine</span>}
      checked={checked}
      disabled={!suite.currentRevisionId || (!checked && selection.full)}
      onChange={() => selection.toggle(suite)}
    />
  );
}
/** Appears once something is ticked; Combine needs two. */
export function CombineBar({ selection }: { selection: SuiteSelection }) {
  const [open, setOpen] = useState(false);
  const count = selection.chosen.length;
  if (!count) return null;
  return (
    <div className="combine-bar">
      <span role="status">
        {count} {count === 1 ? 'suite' : 'suites'} selected
        {count < 2 ? '. Select another to combine them.' : ''}
      </span>
      <Button size="sm" variant="text" onClick={selection.clear}>
        Clear
      </Button>
      <Button size="sm" variant="primary" disabled={count < 2} onClick={() => setOpen(true)}>
        Combine
      </Button>
      {open && <CombineDialog suites={selection.chosen} close={() => setOpen(false)} />}
    </div>
  );
}
