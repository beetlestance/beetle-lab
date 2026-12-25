import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { Suite } from '@beetle/contracts/api';
import { useWriteLocked } from '../../app/access.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Button } from '../../components/Button.js';
import { useToast } from '../../components/Toast.js';
import { ConfirmDeletion } from '../namespace-deletion/ConfirmDeletion.js';

/** Decision 096: deletes the open suite after its name is typed; Beetle refuses one that has runs or exports. */
export function DeleteSuiteButton({ suite }: { suite: Suite }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const readOnly = useWriteLocked();
  const [open, setOpen] = useState(false);
  const { organizationId, workspaceId } = suite.scope;
  const done = () => {
    toast.show(`${suite.name} is deleted.`);
    // Leave first: refreshing the open suite would show it as not found for a moment.
    void navigate(routes.suites(organizationId, workspaceId), { replace: true });
    client.removeQueries({ queryKey: queryKeys.suite(organizationId, workspaceId, suite.id), type: 'inactive' });
    void client.invalidateQueries({ queryKey: queryKeys.workspace(organizationId, workspaceId) });
  };
  return (
    <>
      <Button disabled={readOnly} onClick={() => setOpen(true)}>
        Delete
      </Button>
      {open && (
        <ConfirmDeletion
          target={{ kind: 'suite', entity: suite }}
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            done();
          }}
        />
      )}
    </>
  );
}
