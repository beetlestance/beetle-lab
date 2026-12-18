import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiClientFailure, UpgradeStatus } from '@beetle/contracts/api';
import { errorMessage, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Button } from '../../components/Button.js';
import { BlockerList } from './blocked.js';
import { blockedTitle, upgradeBlockers } from './blockers.js';
import { StagingUploads } from './discard.js';
import { UpgradePanel } from './panel.js';
import { ActivateButton } from './confirm.js';
import { Confirm } from './confirm.js';
import { HostPanel } from './host-panels.js';
import { command, drainedCommands } from './model.js';

type Action = 'start' | 'cancel' | 'activate';
const scope = { kind: 'installation' } as const;

/** Each control replies with the status it leaves behind; the screen shows that reply at once. */
function useUpgradeAction(status: UpgradeStatus) {
  const api = useApi();
  const client = useQueryClient();
  const [busy, setBusy] = useState<Action | null>(null);
  const [failure, setFailure] = useState<ApiClientFailure | null>(null);
  const run = async (action: Action) => {
    setBusy(action);
    setFailure(null);
    const call =
      action === 'start'
        ? api.startUpgradeDrain({ body: { scope } })
        : action === 'cancel'
          ? api.cancelUpgradeDrain({ body: { scope } })
          : api.activateUpgrade({ body: { scope, operationId: status.operationId! } });
    const reply = await call.catch(() => ({ ok: false as const, error: { kind: 'transport' as const } }));
    setBusy(null);
    if (reply.ok) client.setQueryData(queryKeys.upgradeStatus, reply.value);
    else setFailure(reply.error);
  };
  return { busy, failure, run };
}

function Failure({ failure }: { failure: ApiClientFailure | null }) {
  if (!failure) return null;
  const text =
    failure.protocol?.code === 'conflict'
      ? 'The upgrade moved on since this page was read. Nothing changed; the status below is current.'
      : errorMessage(failure);
  return <p role="alert">{text}</p>;
}

/**
 * Open: Prepare is the primary action only when a newer release is known. Otherwise (up to date,
 * check off, failed or not run) it stays as a quiet link: an offline host may hold a downloaded
 * release, and the host step refuses one that is not next anyway.
 */
function OpenControls({
  status,
  start,
  busy,
  upgradeKnown,
  onPrepare,
}: {
  status: UpgradeStatus;
  start: () => void;
  busy: boolean;
  upgradeKnown: boolean;
  onPrepare?: (() => void) | undefined;
}) {
  const [asking, setAsking] = useState(false);
  // Decision 071: preparing runs the pre-checks, the newer release's floor among them.
  const ask = () => {
    onPrepare?.();
    setAsking(true);
  };
  const blockers = upgradeBlockers(status);
  const title = blockedTitle(blockers);
  return (
    <>
      <div className="upgrade-phase">
        <p>No upgrade is in progress.</p>
        {upgradeKnown ? (
          <div className="upgrade-phase-actions">
            <Button size="sm" variant="primary" disabled={busy} onClick={ask}>
              Prepare upgrade…
            </Button>
          </div>
        ) : (
          <p className="upgrade-prepare-quiet">
            Upgrading from a downloaded release?{' '}
            <Button size="sm" variant="text" disabled={busy} onClick={ask}>
              Prepare upgrade…
            </Button>
          </p>
        )}
        {asking && (
          <Confirm title="Prepare upgrade" confirm="Start draining" close={() => setAsking(false)} act={start}>
            <p>
              New runs, exports, uploads and changes pause until the upgrade finishes or you cancel it. Work already
              running keeps going; nothing is cancelled for you.
            </p>
            <p>When every count reaches zero, this page shows the commands to run on the host.</p>
            <p>The pre-checks on this page name anything the host step would refuse.</p>
          </Confirm>
        )}
      </div>
      {title && (
        <UpgradePanel title={title} summary={reasonsSummary(blockers.length, 'Preparing is possible; the host step')}>
          <BlockerList blockers={blockers} />
        </UpgradePanel>
      )}
    </>
  );
}

/** "The upgrade waits on 3 reasons below." with who waits leading. */
function reasonsSummary(count: number, who = 'New work is paused. The upgrade'): string {
  return `${who} waits on ${count === 1 ? 'the reason' : `${count.toLocaleString()} reasons`} below.`;
}

/** Draining: what the drain still waits for and what blocks the host step; once clear, the host commands. */
function Draining({ status, cancel, busy }: { status: UpgradeStatus; cancel: () => void; busy: boolean }) {
  const blockers = upgradeBlockers(status);
  const ready = !blockers.some((blocker) => blocker.kind !== 'check');
  return (
    <UpgradePanel
      title={ready ? 'Ready to upgrade' : (blockedTitle(blockers) ?? 'Draining for upgrade')}
      summary={
        ready
          ? 'Nothing is running. Run these commands on the host, then come back here to activate.'
          : reasonsSummary(blockers.length)
      }
      actions={
        <Button size="sm" disabled={busy} onClick={cancel}>
          Cancel upgrade
        </Button>
      }
    >
      <BlockerList blockers={blockers} details={{ uploads: <StagingUploads /> }} />
      {ready && (
        <ol className="upgrade-drained" aria-label="Drained commands">
          {drainedCommands.map((line) => (
            <li key={line}>
              <code>{line}</code>
            </li>
          ))}
        </ol>
      )}
    </UpgradePanel>
  );
}

/** Fenced without a host record for this operation: the generic pause, Activate and the rollback command. */
function Fenced({ activate, busy, refresh }: { activate: () => void; busy: boolean; refresh: () => void }) {
  return (
    <UpgradePanel
      title="Paused for upgrade"
      summary="The host has swapped in the next release. Reading and cancelling work; new work waits."
      actions={
        <>
          <Button size="sm" onClick={refresh}>
            Refresh
          </Button>
          <ActivateButton activate={activate} busy={busy} />
        </>
      }
    >
      <p className="upgrade-panel-text">
        Check this release, then activate it here, or roll back with <code>{command('rollback')}</code>.
      </p>
    </UpgradePanel>
  );
}

function Activated() {
  return (
    <UpgradePanel
      tone="info"
      title="Activated"
      summary="New work is open on this release. Setup records the activation on the host the next time the services start."
    />
  );
}

/** The pause and its controls, by phase; a host record of this upgrade takes the phase's place. */
export function UpgradeControls({
  status,
  refresh,
  upgradeKnown,
  onPrepare,
}: {
  status: UpgradeStatus;
  refresh: () => void;
  /** A newer release is known, so Prepare is the primary action. */
  upgradeKnown: boolean;
  /** Called as the administrator opens Prepare upgrade (decision 071's pre-checks). */
  onPrepare?: () => void;
}) {
  const { busy, failure, run } = useUpgradeAction(status);
  const working = busy !== null;
  const activate = () => void run('activate');
  const panel = {
    open: (
      <OpenControls
        status={status}
        start={() => void run('start')}
        busy={working}
        upgradeKnown={upgradeKnown}
        onPrepare={onPrepare}
      />
    ),
    draining: <Draining status={status} cancel={() => void run('cancel')} busy={working} />,
    fenced: <Fenced activate={activate} busy={working} refresh={refresh} />,
    activated: <Activated />,
  }[status.phase];
  return (
    <>
      <HostPanel status={status} activate={activate} busy={working} refresh={refresh} fallback={panel} />
      <Failure failure={failure} />
    </>
  );
}
