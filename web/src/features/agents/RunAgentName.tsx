import { useQuery } from '@tanstack/react-query';
import type { Run } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';

/** Says where a run ran when that was a remote agent; while it is queued, what its starter chose. */
export function RunAgentName({ run }: { run: Pick<Run, 'id' | 'scope' | 'state' | 'runOn'> }) {
  const api = useApi();
  const params = { organizationId: run.scope.organizationId, workspaceId: run.scope.workspaceId, runId: run.id };
  const query = useQuery({
    queryKey: [...queryKeys.runAgent(run.id), run.state === 'queued'],
    queryFn: ({ signal }) => readResult(api.getRunAgent({ params, signal })),
    enabled: run.state !== 'queued',
  });
  const agent = query.data?.agent;
  if (agent) return agent.kind === 'remote' ? <span> on {agent.name}</span> : null;
  if (run.runOn?.kind === 'agent') return <span> for {run.runOn.agentName}</span>;
  return run.runOn?.kind === 'label' ? <span> for agents labelled {run.runOn.label}</span> : null;
}
