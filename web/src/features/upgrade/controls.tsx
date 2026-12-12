import { useState } from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiClientFailure, UpgradeStatus } from '@beetle/contracts/api';
import { errorMessage, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { BlockerList } from './blocked.js';
import { blockedTitle, upgradeBlockers } from './blockers.js';
import { StagingUploads } from './discard.js';
import { UpgradePanel } from './panel.js';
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

function Confirm(props: { title: string; confirm: string; close: () => void; act: () => void; children: ReactNode }) {
  return (
    <Dialog
      title={props.title}
      onClose={props.close}
      actions={
        <>
          <Button onClick={props.close}>Keep as is</Button>
          <Button
            variant="primary"
            onClick={() => {
              props.close();
              props.act();
            }}
          >
            {props.confirm}
          </Button>
        </>
      }
    >
      {props.children}
    </Dialog>
  );
}

function OpenControls({ status, start, busy }: { status: UpgradeStatus; start: () => void; busy: boolean }) {
  const [asking, setAsking] = useState(false);
  const blockers = upgradeBlockers(status);
  const title = blockedTitle(blockers);
  return (
    <>
      <div className="upgrade-phase">
        <p>No upgrade is in progress.</p>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => setAsking(true)}>
          Prepare upgrade…
        </Button>
        {asking && (
          <Confirm title="Prepare upgrade" confirm="Start draining" close={() => setAsking(false)} act={start}>
            <p>
              New runs, exports, uploads and changes pause until the upgrade finishes or you cancel it. Work already
              running keeps going; nothing is cancelled for you.
            </p>
            <p>When every count reaches zero, this page shows the commands to run on the host.</p>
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

function Fenced({ activate, busy, refresh }: { activate: () => void; busy: boolean; refresh: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <Banner
      tone="warning"
      live={false}
      title="Paused for upgrade"
      actions={
        <>
          <Button size="sm" onClick={refresh}>
            Refresh
          </Button>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => setAsking(true)}>
            Activate…
          </Button>
        </>
      }
    >
      The host has swapped in the next release. Reading and cancelling work; new work waits. Check this release, then
      activate it here, or roll back with <code>{command('rollback')}</code>.
      {asking && (
        <Confirm title="Activate this release" confirm="Activate" close={() => setAsking(false)} act={activate}>
          <p>New work opens on this release at once. After activation the backup can no longer be rolled back.</p>
          <p>Setup records the activation on the host the next time the services start.</p>
        </Confirm>
      )}
    </Banner>
  );
}

/** The pause and its controls, by phase. */
export function UpgradeControls({ status, refresh }: { status: UpgradeStatus; refresh: () => void }) {
  const { busy, failure, run } = useUpgradeAction(status);
  const working = busy !== null;
  const panel = {
    open: <OpenControls status={status} start={() => void run('start')} busy={working} />,
    draining: <Draining status={status} cancel={() => void run('cancel')} busy={working} />,
    fenced: <Fenced activate={() => void run('activate')} busy={working} refresh={refresh} />,
    activated: (
      <Banner tone="info" live={false} title="Activated">
        New work is open on this release. Setup records the activation on the host the next time the services start.
      </Banner>
    ),
  }[status.phase];
  return (
    <>
      {panel}
      <Failure failure={failure} />
    </>
  );
}
