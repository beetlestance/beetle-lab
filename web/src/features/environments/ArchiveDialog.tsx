import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Environment } from '@beetle/contracts/api';
import { errorMessage, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { useWrite } from '../suites/useWrite.js';

export function ArchiveDialog({ environment, close }: { environment: Environment; close: () => void }) {
  const api = useApi();
  const client = useQueryClient();
  const { scope } = environment;
  const write = useWrite<{ requestId: string }, Environment>(
    ({ requestId }, signal) =>
      api.archiveEnvironment({
        params: { organizationId: scope.organizationId, workspaceId: scope.workspaceId, environmentId: environment.id },
        body: { scope, requestId, expectedVersion: environment.version },
        signal,
      }),
    () => client.invalidateQueries({ queryKey: queryKeys.environments(scope.organizationId, scope.workspaceId) }),
  );
  useEffect(() => {
    if (write.value) close();
  }, [write.value]);
  return (
    <Dialog
      title={`Archive ${environment.name}?`}
      role="alertdialog"
      onClose={close}
      dismissible={!write.pending}
      description="No new runs can start in it, and suites that list it stop offering it. Past runs keep what they ran with."
      actions={
        <>
          <Button variant="text" disabled={write.pending} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={write.pending}
            loadingLabel="Archiving…"
            onClick={() => (write.unknown ? write.replay() : void write.submit({ requestId: crypto.randomUUID() }))}
          >
            Archive
          </Button>
        </>
      }
    >
      {write.failure && <Banner tone="danger">{errorMessage(write.failure)}</Banner>}
    </Dialog>
  );
}
