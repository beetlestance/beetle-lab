import { ScriptSource } from './ScriptSource.js';
import { useQueries } from '@tanstack/react-query';
import type { ExportJob } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Button } from '../../components/Button.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { maximumShownScriptBytes } from '../exports/scriptText.js';
import type { RevisionExport } from '../exports/ExportDialog.js';
import { EarlierScript } from './EarlierScript.js';
import { useRevisionScript } from './useRevisionScript.js';
import type { ScriptRevision } from '../exports/prepare.js';

/** The files the script opens: an environment's own where it chose one, else the shared ones. */
function scriptInputs(revision: ScriptRevision): readonly { id: string }[] {
  const entry = revision.environments?.environments.find((item) => item.environmentId === revision.environmentId);
  if (!entry) return revision.inputManifest;
  const config = revision.config as {
    datasets?: { id: string; input?: { id: string } }[];
    requests?: { id: string; body?: { input?: { id: string } } }[];
  };
  const chosen = (choices: typeof entry.datasets, id: string, shared: { id: string } | undefined) => {
    const choice = choices.find((item) => item.id === id);
    return choice?.use === 'own' ? choice.input : shared;
  };
  const pins = [
    ...(config.datasets ?? []).map((dataset) => chosen(entry.datasets, dataset.id, dataset.input)),
    ...(config.requests ?? [])
      .filter((request) => entry.requests.includes(request.id))
      .map((request) => chosen(entry.bodies, request.id, request.body?.input)),
  ].filter((pin): pin is { id: string } => !!pin);
  return [...new Map(pins.map((pin) => [pin.id, pin])).values()];
}
/** Names of the input files the script opens, from the revision's input manifest (bounded). */
function useInputNames(revision: ScriptRevision): string[] | undefined {
  const api = useApi();
  const { organizationId, workspaceId } = revision.scope;
  const reads = useQueries({
    queries: scriptInputs(revision)
      .slice(0, 64)
      .map((entry) => ({
        queryKey: queryKeys.input(organizationId, workspaceId, entry.id),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          readResult(api.getInput({ params: { organizationId, workspaceId, inputId: entry.id }, signal })),
      })),
  });
  if (reads.some((read) => !read.data)) return undefined;
  return reads.map((read) => read.data!.name);
}

function NoScript({
  job,
  flow,
  open,
  earlier,
}: {
  job: ExportJob | undefined;
  flow: RevisionExport;
  open: () => void;
  earlier: boolean;
}) {
  if (job && job.state !== 'ready' && job.state !== 'failed' && job.state !== 'cancelled')
    return (
      <EmptyState title="The script is being prepared" compact actions={<Button onClick={open}>Show progress</Button>}>
        The agent is writing a standalone k6 script for this revision. It appears here when it is ready.
      </EmptyState>
    );
  return (
    <EmptyState
      title={earlier ? 'The newest script attempt did not finish' : 'No standalone k6 script yet'}
      compact
      actions={
        <Button variant="primary" onClick={open}>
          Prepare script
        </Button>
      }
    >
      The agent builds a standalone k6 script on request from the saved revision; no load is sent.
      {flow.job?.state === 'failed' ? ' The last attempt failed.' : ''}
    </EmptyState>
  );
}

/**
 * The saved definition is what every run of this revision executes (the agent compiles it
 * at run time), so it stays readable before any standalone script has been exported.
 */
function SavedDefinition({ revision }: { revision: ScriptRevision }) {
  const text = JSON.stringify(revision.config, null, 2);
  return (
    <section className="script-definition" aria-label="Saved definition">
      <h2>Saved definition</h2>
      <p className="script-note">
        {revision.environments
          ? 'The shared setup, before an environment fills it in'
          : 'What every run of this revision executes, as saved'}{' '}
        (digest <code>{revision.digest.slice(0, 8)}</code>). Read-only.
      </p>
      {text.length > maximumShownScriptBytes ? (
        <p className="script-note">The definition is too large to show here.</p>
      ) : (
        <ScriptSource text={text} label="Saved definition source" note="Prepare script for a standalone k6 file." />
      )}
    </section>
  );
}

type ScriptRead = { data?: string | undefined; isError: boolean; isPending: boolean; error: Error | null };

function ReadyScript({ job, names, script }: { job: ExportJob; names: string[] | undefined; script: ScriptRead }) {
  const put = names?.length ? ` Put ${names.join(', ')} next to it.` : '';
  return (
    <>
      <p className="script-note">
        Runs with plain k6: <code>k6 run {job.artifact!.name}</code>.{put}
      </p>
      {script.isPending && <LoadingState label="Reading the script…" />}
      {script.isError && (
        <p role="alert" className="field-error">
          {script.error?.message ?? 'The script could not be read.'}
        </p>
      )}
      {script.data !== undefined && <ScriptSource text={script.data} />}
    </>
  );
}

/** No ready latest export: the last ready script of the revision when one exists, else the saved definition. */
function PendingScript({ revision, flow, open }: { revision: ScriptRevision; flow: RevisionExport; open: () => void }) {
  const job = flow.job;
  const secretFree = !(revision.config as { secrets?: unknown[] }).secrets?.length;
  // With no export at all there is no earlier script; a secret-bearing revision is refused by the read.
  const earlier = useRevisionScript(revision, secretFree && !!job);
  return (
    <>
      <NoScript job={job} flow={flow} open={open} earlier={!!earlier.data} />
      {earlier.isError && (
        <p role="alert" className="field-error">
          {earlier.error.message}
        </p>
      )}
      {earlier.data ? <EarlierScript earlier={earlier.data} job={job} /> : <SavedDefinition revision={revision} />}
    </>
  );
}

/** "Script / revision": the exported script with line numbers, or a way to prepare one. */
export function ScriptTab({
  revision,
  flow,
  script,
  open,
}: {
  revision: ScriptRevision;
  flow: RevisionExport;
  script: ScriptRead;
  open: () => void;
}) {
  const names = useInputNames(revision);
  const job = flow.job;
  if (flow.listing.isError || flow.detail.isError)
    return (
      <div role="alert">
        <p className="field-error">Could not read this revision’s exports.</p>
        <Button
          onClick={() => {
            void flow.listing.refetch();
            if (flow.detail.isError) void flow.detail.refetch();
          }}
        >
          Retry exports
        </Button>
      </div>
    );
  if (flow.listing.isPending) return <LoadingState label="Looking for this revision’s script…" />;
  if (job?.state !== 'ready' || !job.artifact) return <PendingScript revision={revision} flow={flow} open={open} />;
  if (job.artifact.bytes > maximumShownScriptBytes)
    return (
      <EmptyState
        title="The script is too large to show here"
        compact
        actions={<Button onClick={open}>Download</Button>}
      >
        It is {job.artifact.bytes.toLocaleString('en-US')} bytes. Download it to read it.
      </EmptyState>
    );
  return <ReadyScript job={job} names={names} script={script} />;
}
