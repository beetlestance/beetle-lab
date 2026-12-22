import { useState } from 'react';
import type { Run, RunSetAside } from '@beetle/contracts/api';
import { useAccess } from '../../../app/access.js';
import { Banner } from '../../../components/Banner.js';
import { Button } from '../../../components/Button.js';
import { Dialog } from '../../../components/Dialog.js';
import { formatTime } from '../../run-results/format.js';
import { useSetAsideClearance } from './useSetAsideClearance.js';
import { WriteError } from './WriteError.js';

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
 * An Owner or Admin may ask for the checks to run again once the records were repaired (`readOnly` hides it).
 */
export function SetAsideNotice({ run, readOnly = true }: { run: Run; readOnly?: boolean }) {
  const setAside = run.setAside;
  const { isAdmin } = useAccess();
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
      {!readOnly && isAdmin && <ClearSetAside run={run} />}
    </Banner>
  );
}

/** The fixed sentence for a refused clearance, or null when the generic error applies. */
function refusal(reason: string | undefined): string | null {
  if (reason === 'not_set_aside') return 'This run is no longer set aside. Refresh the run to see its current state.';
  if (reason === 'active') return 'The run has not finished, so it cannot be checked yet.';
  if (reason !== undefined && Object.hasOwn(REASONS, reason))
    return `Checked again: ${REASONS[reason as RunSetAside['reason']]}. The run stays set aside. Reason ${reason}.`;
  return null;
}

function ClearSetAside({ run }: { run: Run }) {
  const { clear, write, reason } = useSetAsideClearance(run);
  const [asking, setAsking] = useState(false);
  const refused = refusal(reason);
  return (
    <>
      <p>
        <Button size="sm" onClick={() => setAsking(true)} disabled={write.pending}>
          Check again and clear…
        </Button>
      </p>
      {refused ? (
        <p role="alert" className="result-inline-error">
          {refused}
        </p>
      ) : (
        <WriteError write={write} label="Retry" />
      )}
      {asking && (
        <Dialog
          title="Check this run again?"
          role="alertdialog"
          dismissible={!write.pending}
          onClose={() => setAsking(false)}
          description={
            <p>
              Beetle Lab runs the same checks again. Only if its records now agree is the run cleared, and a permanent
              record of the clearance is kept, and background work picks it up again at once. If the records still
              disagree, nothing changes.
            </p>
          }
          actions={
            <>
              <Button variant="text" onClick={() => setAsking(false)} disabled={write.pending}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => clear(() => setAsking(false))} disabled={write.pending}>
                Check and clear
              </Button>
            </>
          }
        />
      )}
    </>
  );
}
