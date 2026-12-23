import { useQuery } from '@tanstack/react-query';
import type { Run } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';

/** Says where a run ran, only when that was a remote agent. */
export function RunAgentName({ run }: { run: Pick<Run, 'id' | 'scope' | 'state'> }) {
  const api = useApi();
  const params = { organizationId: run.scope.organizationId, workspaceId: run.scope.workspaceId, runId: run.id };
  const query = useQuery({
    queryKey: [...queryKeys.runAgent(run.id), run.state === 'queued'],
    queryFn: ({ signal }) => readResult(api.getRunAgent({ params, signal })),
    enabled: run.state !== 'queued',
  });
  const agent = query.data?.agent;
  return agent?.kind === 'remote' ? <span> on {agent.name}</span> : null;
}
