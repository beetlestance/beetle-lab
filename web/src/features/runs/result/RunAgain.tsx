import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { Environment, Run } from '@beetle/contracts/api';
import { readResult, useApi } from '../../../app/api.js';
import { useWriteLocked } from '../../../app/access.js';
import { queryKeys } from '../../../app/queries.js';
import { routes } from '../../../app/routes.js';
import { Button } from '../../../components/Button.js';
import { Dialog } from '../../../components/Dialog.js';
import { TextInput } from '../../../components/Fields.js';
import { environmentsOf, isProtected, useWorkspaceEnvironments } from '../../environments/useEnvironments.js';
import { terminal } from '../terminal.js';
import { useWrite } from './useWrite.js';
import { WriteError } from './WriteError.js';

/** Why this run cannot run again when the server names a reason; otherwise the generic write error. */
function RetryRefusal({ write }: { write: ReturnType<typeof useWrite> }) {
  const reason = write.error?.failure.protocol?.reason;
  if (reason !== 'cleanup_in_progress' && reason !== 'active')
    return <WriteError write={write} label="Retry the same start" />;
  return (
    <p role="alert" className="result-inline-error">
      {reason === 'active' ? 'This run has not ended yet.' : 'This run is being removed, so it cannot run again.'}
    </p>
  );
}
function useRetry(run: Run) {
  const api = useApi();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { organizationId, workspaceId } = run.scope;
  const write = useWrite(`${organizationId}/${workspaceId}/${run.id}/again`);
  function start(expectedDigest?: string) {
    const body = { scope: run.scope, requestId: crypto.randomUUID(), ...(expectedDigest ? { expectedDigest } : {}) };
    write.start(
      (signal) => api.retryRun({ params: { organizationId, workspaceId, runId: run.id }, body, signal }),
      (created) => {
        void client.invalidateQueries({ queryKey: queryKeys.runs(organizationId, workspaceId) });
        void navigate(routes.run(organizationId, workspaceId, created.id));
      },
    );
  }
  return { write, start };
}
/** A protected environment shows what will run again and, when set so, asks for its name. */
function ProtectedRetry({
  run,
  environment,
  start,
  close,
}: {
  run: Run;
  environment: Environment;
  start: (digest: string) => void;
  close: () => void;
}) {
  const api = useApi();
  const { organizationId, workspaceId } = run.scope;
  const [typed, setTyped] = useState('');
  const config = useQuery({
    queryKey: [...queryKeys.runConfig(organizationId, workspaceId, run.id), 'retry'],
    staleTime: 0,
    queryFn: ({ signal }) =>
      readResult(api.getRunConfig({ params: { organizationId, workspaceId, runId: run.id }, signal })),
  });
  const confirmed = !environment.confirm || typed.trim() === environment.name;
  const target = (config.data?.config as { target?: string } | undefined)?.target;
  return (
    <Dialog
      title={`Run again in ${environment.name}?`}
      role="alertdialog"
      onClose={close}
      description={`The same configuration runs again${target ? `, against ${target}` : ''}. Changes made to the environment or suite since then are not used.`}
      actions={
        <>
          <Button variant="text" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!config.data || !confirmed}
            onClick={() => {
              start(config.data!.digest);
              close();
            }}
          >
            Run again
          </Button>
        </>
      }
    >
      {environment.confirm && (
        <TextInput
          label={`Type ${environment.name} to confirm`}
          value={typed}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setTyped(event.target.value)}
        />
      )}
    </Dialog>
  );
}
/**
 * Retries the run (decision 050): the backend creates a new Run from this run's recorded
 * revision, profile, budget, policy and settings snapshot, then this view opens it.
 */
export function RunAgain({ run, phone }: { run: Run; phone: boolean }) {
  const locked = useWriteLocked(run.scope.workspaceId);
  const { write, start } = useRetry(run);
  const environments = useWorkspaceEnvironments(run.scope);
  const [asking, setAsking] = useState(false);
  if (!terminal(run) || locked) return null;
  const environment = environmentsOf(environments.data?.items).find((item) => item.id === run.environment?.id);
  const guarded = environment && isProtected(environment) ? environment : undefined;
  return (
    <span className="result-action">
      <Button
        variant={phone ? 'secondary' : 'primary'}
        size="sm"
        loading={write.pending}
        loadingLabel="Starting…"
        // Which environments are protected has to be known before a run in one can start again.
        disabled={!!run.environment && environments.isPending}
        onClick={() => (guarded ? setAsking(true) : start())}
      >
        Run again
      </Button>
      <RetryRefusal write={write} />
      {asking && guarded && (
        <ProtectedRetry run={run} environment={guarded} start={start} close={() => setAsking(false)} />
      )}
    </span>
  );
}
