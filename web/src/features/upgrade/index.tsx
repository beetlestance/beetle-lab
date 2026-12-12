import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { UpgradeStatus } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { LoadingState } from '../../components/States.js';
import { UpdateCheckSetting, useReleaseCheck } from '../release-notice/index.js';
import { ReleaseCheck } from './check.js';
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
  const release = useReleaseCheck(status.release.name);
  const unfinished = unfinishedText(status.unfinished);
  return (
    <div className="upgrade">
      <section className="upgrade-release" aria-label="Release">
        <div className="upgrade-version">
          <p>
            <strong>{releaseText(status)}</strong> · metadata schema {status.release.metadataSchema}
          </p>
          <Button size="sm" loading={release.checking} loadingLabel="Checking…" onClick={() => void release.check()}>
            Check for upgrade
          </Button>
        </div>
        <ReleaseCheck view={release.view} installed={status.release.name} checking={release.checking} />
      </section>
      <UpgradeControls status={status} refresh={refresh} upgradeKnown={release.upgrade} />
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
    </div>
  );
}
