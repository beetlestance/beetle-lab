import { Link } from 'react-router-dom';
import type { Run } from '@beetle/contracts/api';
import { routes } from '../../../app/routes.js';
import { useWriteLocked } from '../../../app/access.js';
import { useSessionAccess } from '../../../app/session.js';
import { Button } from '../../../components/Button.js';
import { Badge } from '../../../components/Badge.js';
import { usePin } from './usePin.js';
import { terminal } from '../terminal.js';
import { WriteError } from './WriteError.js';

export function PinControl({
  run,
  compact = false,
  label,
  shortLabel = false,
}: {
  run: Run;
  compact?: boolean;
  label?: string;
  shortLabel?: boolean;
}) {
  const pin = usePin(run);
  const { readOnly } = useSessionAccess();
  const locked = useWriteLocked(run.scope.workspaceId);
  if (!terminal(run)) return null;
  if (locked) return run.pinned ? <Badge tone="strong">{readOnly ? 'Pinned at backup' : 'Pinned'}</Badge> : null;
  return (
    <span className={compact ? 'history-pin' : 'result-action'}>
      <PinButton pin={pin} compact={compact} label={label} shortLabel={shortLabel} />
      <PinFeedback pin={pin} run={run} />
    </span>
  );
}

type Pin = ReturnType<typeof usePin>;
function PinButton({
  pin,
  compact,
  label,
  shortLabel,
}: {
  pin: Pin;
  compact: boolean;
  label: string | undefined;
  shortLabel: boolean;
}) {
  return (
    <Button
      size="sm"
      variant={compact ? 'text' : shortLabel ? 'inverse' : 'secondary'}
      aria-label={label ? `${pinWord(pin)} run ${label}` : shortLabel && !pin.pinned ? 'Pin this run' : undefined}
      aria-pressed={pin.pinned}
      loading={pin.write.pending}
      loadingLabel={pin.pinned ? 'Unpinning…' : 'Pinning…'}
      disabled={pin.reason === 'cleanup_in_progress' || !!pin.write.error?.unknown}
      onClick={pin.toggle}
    >
      <PinLabel compact={compact} pinned={pin.pinned} shortLabel={shortLabel} />
    </Button>
  );
}

function PinFeedback({ pin, run }: { pin: Pin; run: Run }) {
  const { organizationId, workspaceId } = run.scope;
  return (
    <>
      {pin.reason === 'pin_limit' ? (
        <p role="alert" className="result-inline-error">
          256 runs are pinned in this workspace. Unpin one to pin this run.{' '}
          <Link to={routes.pinnedRuns(organizationId, workspaceId)}>See pinned runs</Link>
        </p>
      ) : pin.reason === 'cleanup_in_progress' ? (
        <p role="alert" className="result-inline-error">
          This run is being removed, so it can no longer be pinned.
        </p>
      ) : (
        <>
          <WriteError write={pin.write} label="Retry" />
          {pin.write.error && !pin.write.error.unknown && (
            <Button variant="text" size="sm" onClick={pin.toggle}>
              Try again
            </Button>
          )}
        </>
      )}
    </>
  );
}

/** The visible word leads the accessible name (WCAG 2.5.3); pressed state says pinned or not. */
function pinWord(pin: Pin): string {
  if (pin.write.pending) return pin.pinned ? 'Unpinning…' : 'Pinning…';
  return pin.pinned ? 'Pinned' : 'Pin';
}

function PinLabel({ compact, pinned, shortLabel }: { compact: boolean; pinned: boolean; shortLabel: boolean }) {
  return (
    <>
      {compact ? (
        <>
          <span aria-hidden="true">{pinned ? '◆' : '◇'}</span> <span>{pinned ? 'Pinned' : 'Pin'}</span>
        </>
      ) : pinned ? (
        '✓ Pinned'
      ) : shortLabel ? (
        'Pin'
      ) : (
        'Pin this run'
      )}
    </>
  );
}
