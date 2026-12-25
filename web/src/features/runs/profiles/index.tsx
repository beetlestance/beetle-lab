import { useQuery } from '@tanstack/react-query';
import { artifactDownload } from '@beetle/contracts';
import { runArtifactContentPath } from '@beetle/contracts/api';
import type { Run, RunRecording } from '@beetle/contracts/api';
import { PPROF, RECORDINGS } from '@beetle/contracts/recordings';
import { readResult, useApi } from '../../../app/api.js';
import { useSessionAccess } from '../../../app/session.js';
import { useAdminLocked, useRunLocked } from '../../../app/access.js';
import { queryKeys } from '../../../app/queries.js';
import { Button } from '../../../components/Button.js';
import { formatBytes } from '../../run-results/format.js';
import { ProfileTable } from './Summary.js';
import { reasons, SNAPSHOT_NODE_ONLY, titles, unread } from './words.js';
import './profiles.css';

function useProfiles(run: Run) {
  const api = useApi();
  const { organizationId, workspaceId } = run.scope;
  const params = { organizationId, workspaceId, runId: run.id, attemptId: run.activeAttemptId };
  return useQuery({
    queryKey: [...queryKeys.run(organizationId, workspaceId, run.id), 'profiles', run.activeAttemptId],
    queryFn: ({ signal }) => readResult(api.getRunProfiles({ params, signal })),
    enabled: !!run.recordings,
    refetchInterval: (query) =>
      query.state.data?.recordings.some((item) => item.summaryState === 'pending') ? 2000 : false,
  });
}

function Download({ run, item }: { run: Run; item: RunRecording }) {
  if (!item.artifactId) return null;
  const { kind } = item.format === 'pprof' && item.name !== 'heapSnapshot' ? PPROF[item.name] : RECORDINGS[item.name];
  const href = runArtifactContentPath({
    organizationId: run.scope.organizationId,
    workspaceId: run.scope.workspaceId,
    runId: run.id,
    attemptId: run.activeAttemptId,
    artifactId: item.artifactId,
  });
  return (
    <a
      className="btn btn-secondary btn-sm profile-download"
      href={href}
      download={artifactDownload({ kind, artifactId: item.artifactId }).filename}
    >
      {`Download ${titles[item.name]}${item.bytes === null ? '' : `, ${formatBytes(item.bytes)}`}`}
    </a>
  );
}

/** Lab never opens a snapshot; taking it out needs more than reading the run. */
function Snapshot({ run, item }: { run: Run; item: RunRecording }) {
  const runLocked = useRunLocked(run.scope.workspaceId);
  const adminLocked = useAdminLocked();
  const { readOnly } = useSessionAccess();
  if (!item.artifactId) return null;
  const locked = item.adminsOnly ? adminLocked : runLocked;
  const reason = readOnly
    ? 'A restored backup is read-only and cannot record a download, so it gives no snapshot.'
    : item.adminsOnly
      ? 'Its environment is for admins only, so only an Admin of the organization can download it.'
      : 'Downloading it needs permission to run tests.';
  return (
    <>
      <p>
        It can hold passwords, tokens or user data, and is kept as long as the run. Unzip it and load it in the Memory
        tab of your browser’s developer tools. Each download is written to the audit list.
      </p>
      {locked ? <p>{reason}</p> : <Download run={run} item={item} />}
    </>
  );
}

function notRecorded({ name, reason }: RunRecording): string {
  const why = `Not recorded. ${reason ? reasons[reason] : ''}`;
  return name === 'heapSnapshot' && reason === 'not_offered' ? why + SNAPSHOT_NODE_ONLY : why;
}

function Recording({ run, item }: { run: Run; item: RunRecording }) {
  const title = titles[item.name];
  return (
    <article className="profile-recording" aria-label={title}>
      <h3>{title}</h3>
      {item.status === 'missing' && <p>{notRecorded(item)}</p>}
      {item.summary ? (
        <ProfileTable title={title} summary={item.summary} format={item.format} />
      ) : (
        item.summaryState && <p role="status">{unread[item.summaryState]}</p>
      )}
      {item.name === 'heapSnapshot' ? <Snapshot run={run} item={item} /> : <Download run={run} item={item} />}
    </article>
  );
}

/** What the run recorded inside the service. A missing recording never changes the outcome. */
export function RunProfiles({ run }: { run: Run }) {
  const query = useProfiles(run);
  if (!run.recordings) return null;
  return (
    <section id="result-profiles" className="result-section" aria-labelledby="result-profiles-title">
      <h2 id="result-profiles-title" className="result-section-title">
        Profiles
      </h2>
      {query.isPending && <p role="status">Reading the recordings…</p>}
      {query.isError && (
        <div role="alert">
          <p>The recordings could not be read.</p>
          <Button size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      )}
      {query.data?.recordings.length === 0 && <p className="result-muted">No recordings were published.</p>}
      {query.data?.recordings.map((item) => (
        <Recording key={item.name} run={run} item={item} />
      ))}
    </section>
  );
}
