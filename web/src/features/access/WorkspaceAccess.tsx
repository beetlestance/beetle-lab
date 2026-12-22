import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AccessRole, PrincipalKind, WorkspaceAccessEntry } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Button } from '../../components/Button.js';
import { Select } from '../../components/Fields.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { Status } from '../../components/Badge.js';
import { Table, Td } from '../../components/Table.js';
import { useToast } from '../../components/Toast.js';
import { AddAccess } from './AddAccess.js';
import { ConfirmAction } from './ConfirmAction.js';
import { when, workspaceRoleHelp, workspaceRoleLabel } from './format.js';
import { useAccessAction } from './useAccessAction.js';

const columns = [
  { key: 'who', label: 'Who' },
  { key: 'kind', label: 'Kind' },
  { key: 'role', label: 'Role' },
  { key: 'since', label: 'Granted' },
  { key: 'actions', label: <span className="sr-only">Actions</span> },
];

const kindLabel: Record<PrincipalKind, string> = { user: 'User', service_account: 'Service account' };

/** Workspace / Access (Owners and Admins only): who may use this workspace, and as what. */
export function WorkspaceAccess({ organizationId, workspaceId }: { organizationId: string; workspaceId: string }) {
  const api = useApi();
  const key = queryKeys.workspaceAccess(organizationId, workspaceId);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => readResult(api.listWorkspaceAccess({ params: { organizationId, workspaceId }, signal })),
  });
  return (
    <section className="content-section access-view" aria-label="Workspace access">
      <header className="access-intro">
        <h2 className="sr-only">Access</h2>
        <p>
          Owners and Admins have access to every workspace, so they are not listed. Everyone else sees this workspace
          only when you add them here. {workspaceRoleHelp}
        </p>
      </header>
      <QueryState query={query} loading={<LoadingState variant="table" rows={3} label="Loading access…" />}>
        {({ items }) => (
          <>
            <AddAccess organizationId={organizationId} workspaceId={workspaceId} granted={items} />
            {items.length === 0 ? (
              <EmptyState compact title="Nobody has been added yet">
                Add a person or service account below. Until then only Owners and Admins can open this workspace
                {' (and everyone as a Viewer when the default role for new users is Viewer).'}
              </EmptyState>
            ) : (
              <Table
                caption="People and service accounts with access"
                columns={columns}
                className="access-table"
                scrollLabel="Workspace access"
              >
                {items.map((entry) => (
                  <EntryRow
                    key={`${entry.principalKind}/${entry.principalId}`}
                    entry={entry}
                    scope={{ organizationId, workspaceId }}
                  />
                ))}
              </Table>
            )}
          </>
        )}
      </QueryState>
    </section>
  );
}

type Scope = { organizationId: string; workspaceId: string };

function EntryRow({ entry, scope }: { entry: WorkspaceAccessEntry; scope: Scope }) {
  const api = useApi();
  const toast = useToast();
  const [removing, setRemoving] = useState(false);
  const change = useAccessAction([
    queryKeys.workspaceAccess(scope.organizationId, scope.workspaceId),
    queryKeys.accessUsers,
  ]);
  const params = { ...scope, principalKind: entry.principalKind, principalId: entry.principalId };
  const who = entry.name ?? entry.detail ?? 'Unnamed';
  const setRole = (role: AccessRole) =>
    void change
      .run(() => api.putWorkspaceAccess({ params, body: { role } }))
      .then((done) => done && toast.show(`${who} is now a ${workspaceRoleLabel[role]}.`));
  return (
    <tr>
      <th scope="row">
        {who}
        {entry.name && entry.detail && <small className="access-sub">{entry.detail}</small>}
        {entry.disabled && (
          <small className="access-sub">
            <Status tone="warn">Disabled: no access while disabled</Status>
          </small>
        )}
        {change.failure && <small className="field-error">{change.failure}</small>}
      </th>
      <Td data-label="Kind">{kindLabel[entry.principalKind]}</Td>
      <Td data-label="Role">
        <Select
          label={`Role of ${who}`}
          hideLabel
          value={entry.role}
          disabled={change.busy}
          onChange={(event) => setRole(event.target.value as AccessRole)}
        >
          <option value="member">Member</option>
          <option value="viewer">Viewer</option>
        </Select>
      </Td>
      <Td data-label="Granted" muted>
        {when(entry.grantedAt)}
      </Td>
      <Td className="access-row-actions">
        <Button size="sm" variant="text" aria-label={`Remove ${who}`} onClick={() => setRemoving(true)}>
          Remove
        </Button>
        {removing && <RemoveEntry who={who} params={params} scope={scope} onClose={() => setRemoving(false)} />}
      </Td>
    </tr>
  );
}

function RemoveEntry({
  who,
  params,
  scope,
  onClose,
}: {
  who: string;
  params: Scope & { principalKind: PrincipalKind; principalId: string };
  scope: Scope;
  onClose: () => void;
}) {
  const api = useApi();
  const toast = useToast();
  const action = useAccessAction([
    queryKeys.workspaceAccess(scope.organizationId, scope.workspaceId),
    queryKeys.accessUsers,
  ]);
  const remove = () =>
    void action
      .run(() => api.deleteWorkspaceAccess({ params, body: {} }))
      .then((done) => {
        if (!done) return;
        toast.show(`${who} no longer has access.`);
        onClose();
      });
  return (
    <ConfirmAction
      title={`Remove ${who}?`}
      action="Remove access"
      busy={action.busy}
      failure={action.failure}
      onConfirm={remove}
      onClose={onClose}
    >
      They can no longer open this workspace, unless the default role for new users is Viewer. Their other workspaces
      are not affected.
    </ConfirmAction>
  );
}
