import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Run, RunConfig } from '@beetle/contracts/api';
import { readResult, useApi } from '../../../app/api.js';
import { queryKeys } from '../../../app/queries.js';
import { Button } from '../../../components/Button.js';
import { Dialog } from '../../../components/Dialog.js';
import { QueryState } from '../../../components/QueryState.js';

const levels: Record<RunConfig['values'][number]['level'], string> = {
  organization: 'organisation',
  workspace: 'workspace',
  suite: 'suite',
  person: 'own value',
};
function Values({ run, close }: { run: Run; close: () => void }) {
  const api = useApi();
  const { organizationId, workspaceId } = run.scope;
  const query = useQuery({
    queryKey: queryKeys.runConfig(organizationId, workspaceId, run.id),
    queryFn: ({ signal }) =>
      readResult(api.getRunConfig({ params: { organizationId, workspaceId, runId: run.id }, signal })),
  });
  return (
    <Dialog
      title={`Values used in ${run.environment?.name ?? 'this run'}`}
      description="What the run was started with. Changes made since then do not show here."
      onClose={close}
      actions={<Button onClick={close}>Close</Button>}
    >
      <QueryState query={query}>
        {(data) =>
          data.values.length ? (
            <dl className="result-values">
              {data.values.map((item) => (
                <div key={item.name}>
                  <dt>{item.name}</dt>
                  <dd>
                    <span className="number">{item.value}</span> <small>{levels[item.level]}</small>
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p>This run used no values.</p>
          )
        }
      </QueryState>
    </Dialog>
  );
}
/** The environment a run was in, and on request the values it used. */
export function RunValuesAction({ run }: { run: Run }) {
  const [open, setOpen] = useState(false);
  if (!run.environment) return null;
  return (
    <>
      , in {run.environment.name}{' '}
      <Button variant="text" size="sm" onClick={() => setOpen(true)}>
        Values
      </Button>
      {open && <Values run={run} close={() => setOpen(false)} />}
    </>
  );
}
