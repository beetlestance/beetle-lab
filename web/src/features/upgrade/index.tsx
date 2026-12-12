import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { UpgradeStatus } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { QueryState } from '../../components/QueryState.js';
import { LoadingState } from '../../components/States.js';
import { UpdateCheckSetting } from '../release-notice/index.js';
import { backupText, command, hostCommands, releaseText, unfinishedText } from './model.js';
import { UpgradeControls } from './controls.js';
import './upgrade.css';

/** Read on each visit and every 5 s while draining; leaving the screen cancels and forgets it. */
function useUpgradeStatus() {
  const api = useApi();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.upgradeStatus,
    queryFn: ({ signal }) => readResult(api.getUpgradeStatus({ signal })),
    refetchInterval: (query) => (query.state.data?.phase === 'draining' ? 5000 : false),
  });
  useEffect(
    () => () => {
      void client.cancelQueries({ queryKey: queryKeys.upgradeStatus, exact: true });
      client.removeQueries({ queryKey: queryKeys.upgradeStatus, exact: true });
    },
    [client],
  );
  return query;
}

/** Settings › Installation › Upgrade: what runs now, the pause, unfinished work and the host steps. */
export function Upgrade() {
  const query = useUpgradeStatus();
  return (
    // While Beetle is offline for the upgrade, the last status read stays; the shell says it is offline.
    <QueryState
      query={query}
      retainOnDisconnect
      loading={<LoadingState label="Reading upgrade status…" variant="cards" rows={3} />}
    >
      {(status) => <UpgradeView status={status} refresh={() => void query.refetch()} />}
    </QueryState>
  );
}

function UpgradeView({ status, refresh }: { status: UpgradeStatus; refresh: () => void }) {
  const [checking, setChecking] = useState(false);
  const unfinished = unfinishedText(status.unfinished);
  return (
    <div className="upgrade">
      <div className="upgrade-version">
        <p>
          <strong>{releaseText(status)}</strong> · metadata schema {status.release.metadataSchema}
        </p>
        <Button size="sm" onClick={() => setChecking(true)}>
          Check for upgrade…
        </Button>
      </div>
      <UpgradeControls status={status} refresh={refresh} />
      <dl className="upgrade-facts">
        <dt>Path</dt>
        <dd>One release at a time. Skipping a release is refused; upgrade through each one in turn.</dd>
        <dt>Unfinished work</dt>
        <dd>
          {unfinished ? `${unfinished}. The upgrade waits for it to finish.` : 'None. The installation can drain now.'}
        </dd>
        <dt>Backup</dt>
        <dd>{backupText(status.backup)}</dd>
      </dl>
      <h2 className="settings-subhead">Update notices</h2>
      <UpdateCheckSetting />
      <h2 className="settings-subhead">On the host</h2>
      <ul className="upgrade-steps" aria-label="Upgrade commands">
        {hostCommands.map(({ step, what }) => (
          <li key={step}>
            <code>{command(step)}</code>
            <span>{what}</span>
          </li>
        ))}
      </ul>
      {checking && <CheckDialog close={() => setChecking(false)} />}
    </div>
  );
}

/** The installation never looks for releases online; the check explains how to get the next one. */
function CheckDialog({ close }: { close: () => void }) {
  return (
    <Dialog
      title="Check for upgrade"
      onClose={close}
      actions={
        <Button variant="primary" onClick={close}>
          Close
        </Button>
      }
    >
      <p>
        The Beetle Lab installation does not contact the internet. Unless you turn off Check for updates, this browser
        asks GitHub once a day whether a newer release exists and shows a notice when one does.
      </p>
      <p>
        To upgrade, choose Prepare upgrade on this page, then follow the host commands it shows once work has drained.
        The host step refuses a release that is not the next one.
      </p>
    </Dialog>
  );
}
