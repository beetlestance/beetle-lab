import { useQueryClient } from '@tanstack/react-query';
import type { Run } from '@beetle/contracts/api';
import { useApi } from '../../../app/api.js';
import { queryKeys } from '../../../app/queries.js';
import { useToast } from '../../../components/Toast.js';
import { shortId } from '../../run-results/format.js';
import { useWrite } from './useWrite.js';

/**
 * Decision 064: the owner asks the backend to check a set-aside run again and clear its marker.
 * Nothing is optimistic: the banner goes only when the re-read Run no longer carries `setAside`.
 * A refusal (409) keeps its fixed reason for the banner and re-reads the run.
 */
export function useSetAsideClearance(run: Pick<Run, 'id' | 'scope' | 'activeAttemptId'>) {
  const api = useApi();
  const client = useQueryClient();
  const toast = useToast();
  const { organizationId, workspaceId } = run.scope;
  const write = useWrite(`${organizationId}/${workspaceId}/${run.id}/set-aside-clearance`);
  const reread = () => {
    void client.invalidateQueries({ queryKey: queryKeys.run(organizationId, workspaceId, run.id), exact: true });
    void client.invalidateQueries({ queryKey: [...queryKeys.runs(organizationId, workspaceId), 'page'] });
  };
  function clear(done: () => void) {
    const body = { scope: run.scope, requestId: crypto.randomUUID(), attemptId: run.activeAttemptId };
    const params = { organizationId, workspaceId, runId: run.id };
    write.start(
      (signal) => api.clearRunSetAside({ params, body, signal }),
      () => {
        done();
        toast.show(`Run ${shortId(run.id)} was checked again and is no longer set aside`);
        reread();
      },
      (failure) => {
        done();
        if (!failure.unknown) reread();
      },
    );
  }
  const reason = write.error?.failure.protocol?.reason;
  return { clear, write, reason };
}
