import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { validId } from '../../app/routes.js';
import { queryKeys } from '../../app/queries.js';
import type { RunScope } from './types.js';
import { RunHistory } from './RunHistory.js';
import { RunDetail } from './RunDetail.js';
import './runs.css';
export { RunSavedRevision } from './RunSavedRevision.js';

export function Runs(props: RunScope & { runId?: string }) {
  if (
    !validId(props.organizationId) ||
    !validId(props.workspaceId) ||
    (props.runId !== undefined && !validId(props.runId))
  )
    return <h1>Page not found</h1>;
  return <ScopedRuns key={`${props.organizationId}/${props.workspaceId}/${props.runId ?? ''}`} {...props} />;
}
function ScopedRuns({ organizationId, workspaceId, runId }: RunScope & { runId?: string }) {
  const client = useQueryClient();
  // Leaving cancels unfinished run reads; cached pages stay for a quick return until GC or
  // organization departure (the shell's scope retention) removes them.
  useEffect(
    () => () => void client.cancelQueries({ queryKey: queryKeys.runs(organizationId, workspaceId), type: 'inactive' }),
    [client, organizationId, workspaceId],
  );
  const scope = { organizationId, workspaceId };
  return (
    <section className="content-section runs-page">
      {runId ? <RunDetail {...scope} runId={runId} /> : <RunHistory {...scope} />}
    </section>
  );
}
