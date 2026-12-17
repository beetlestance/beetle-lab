import type { Run, RunSetAside } from '@beetle/contracts/api';
import { Banner } from '../../../components/Banner.js';
import { formatTime } from '../../run-results/format.js';

/** What did not match, for each closed reason (decision 064). */
const REASONS: Readonly<Record<RunSetAside['reason'], string>> = {
  event_history_mismatch: 'its stored event history does not match its records',
  copy_release_mismatch: 'its copy-release record does not match the run',
  output_mismatch: 'its stored output does not match its receipt',
  absence_mismatch: 'its record of missing output does not match its receipt',
  charge_mismatch: 'the storage it is charged for does not match what it holds',
  deletion_mismatch: 'its deletion progress does not match its records',
};
/** Which background work found it. */
const LANES: Readonly<Record<RunSetAside['lane'], string>> = {
  copy_release: 'releasing the agent’s copy',
  retirement: 'retiring its outputs',
  reclaim: 'reclaiming a retired workspace',
  deletion: 'deleting the run',
  settlement: 'settling its deletion',
};

/**
 * A Run whose attempt the backend set aside: its stored records failed an integrity check, so
 * background release, deletion and settlement leave it alone while everything else keeps running.
 */
export function SetAsideNotice({ run }: { run: Pick<Run, 'setAside'> }) {
  const setAside = run.setAside;
  if (!setAside) return null;
  return (
    <Banner tone="warning" live={false} title="This run was set aside" className="result-set-aside">
      <p>
        Beetle Lab found that {REASONS[setAside.reason]} while {LANES[setAside.lane]}, on{' '}
        <time dateTime={setAside.setAsideAt}>{formatTime(setAside.setAsideAt)}</time>. Its results and files are kept as
        they are, and it cannot be deleted. Other runs are not affected.
      </p>
      <p>
        Reason <code>{setAside.reason}</code>
      </p>
    </Banner>
  );
}
