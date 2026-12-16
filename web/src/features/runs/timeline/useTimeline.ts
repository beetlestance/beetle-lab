import { useSessionAccess } from '../../../app/session.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Run } from '@beetle/contracts/api';
import { useApi } from '../../../app/api.js';
import { queryKeys } from '../../../app/queries.js';
import { readTimeline } from './read.js';
import type { Timeline } from './projection.js';
import { useEventStream } from './useEventStream.js';
/** `enabled: false` keeps the hook mounted without reading (a caller that needs events only sometimes). */
export function useTimeline(run: Run, isTerminal: boolean, enabled = true) {
  const api = useApi();
  const { readOnly } = useSessionAccess();
  const client = useQueryClient();
  const { organizationId, workspaceId } = run.scope;
  const runId = run.id;
  const attemptId = run.activeAttemptId;
  const owner = useMemo(
    () => ({ scope: { kind: 'workspace' as const, organizationId, workspaceId }, runId, attemptId, active: true }),
    [api, organizationId, workspaceId, runId, attemptId],
  );
  const queryKey = queryKeys.runEvents(organizationId, workspaceId, runId, attemptId);
  const [finalStarted, setFinalStarted] = useState(false);
  // A Run first seen live follows the event stream until it ends; one first seen terminal never opens it.
  const [streamable] = useState(!isTerminal);
  const streamDrives = useRef(false);
  const query = useQuery({
    queryKey,
    enabled,
    queryFn: ({ signal }) => readTimeline({ api, owner, signal, previous: client.getQueryData<Timeline>(queryKey) }),
    refetchInterval: (query) => {
      if (readOnly || streamDrives.current || query.state.status === 'error') return false;
      return !isTerminal || (finalStarted && query.state.data?.backlog) ? 2000 : false;
    },
    refetchIntervalInBackground: false,
    structuralSharing: false,
  });
  useEffect(() => {
    owner.active = true;
    return () => {
      owner.active = false;
      const key = queryKeys.runEvents(organizationId, workspaceId, runId, attemptId);
      void client.cancelQueries({ queryKey: key, exact: true });
      client.removeQueries({ queryKey: key, exact: true });
    };
  }, [owner, client, organizationId, workspaceId, runId, attemptId]);
  const wanted = enabled && !readOnly && streamable && query.data !== undefined;
  streamDrives.current = useEventStream({ client, key: queryKey, owner, wanted }).drives;
  const wasTerminal = useRef(isTerminal);
  const needsFinal = useRef(false);
  useEffect(() => {
    if (isTerminal && !wasTerminal.current) needsFinal.current = true;
    wasTerminal.current = isTerminal;
    if (!needsFinal.current || query.isFetching || query.isPending) return;
    needsFinal.current = false;
    if (query.isError) return;
    setFinalStarted(true);
    void query.refetch({ cancelRefetch: false });
  }, [isTerminal, query.isFetching, query.isPending, query.isError, query.refetch]);
  // A terminal initial mount may also have a bounded backlog after bootstrap.
  useEffect(() => {
    if (isTerminal && query.isSuccess && query.data.backlog) setFinalStarted(true);
  }, [isTerminal, query.isSuccess, query.data]);
  return query;
}
