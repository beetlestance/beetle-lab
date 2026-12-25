import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { AccessRole, PrincipalKind, WorkspaceAccessEntry } from '@beetle/contracts/api';
import { useAccess } from '../../app/access.js';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Button } from '../../components/Button.js';
import { Select } from '../../components/Fields.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { Status } from '../../components/Badge.js';
import { Table, Td } from '../../components/Table.js';
import { useToast } from '../../components/Toast.js';
import { AddAccess } from './AddAccess.js';
import { ConfirmAction } from './ConfirmAction.js';
import { membersChanged } from '../members/data.js';
import { aRole, roleLabel, when, workspaceRoleHelp, workspaceRoles } from './format.js';
import { useAccessAction } from './useAccessAction.js';

const columns = [
  { key: 'who', label: 'Who' },
  { key: 'kind', label: 'Kind' },
  { key: 'role', label: 'Role here' },
  { key: 'whole', label: 'From the organization' },
  { key: 'since', label: 'Granted' },
  { key: 'actions', label: <span className="sr-only">Actions</span> },
];

const kindLabel: Record<PrincipalKind, string> = { user: 'User', service_account: 'Service account' };

/** Workspace / Access (the organization's Admins only): who may use this workspace, and as what. */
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
          A role on the organization reaches every workspace and is changed under{' '}
          <Link to={routes.organizationMembers(organizationId)}>Members</Link>. A role here holds in this workspace
          only, and the higher of the two counts. The Owner and installation Admins are not listed. {workspaceRoleHelp}
        </p>
      </header>
      <QueryState query={query} loading={<LoadingState variant="table" rows={3} label="Loading access…" />}>
        {({ items }) => (
          <>
            <AddAccess organizationId={organizationId} workspaceId={workspaceId} granted={items} />
            {items.length === 0 ? (
              <EmptyState compact title="Nobody has been added yet">
                Add a person or service account above. Until then only the Owner and installation Admins can open this
                workspace.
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

const nameOf = (entry: WorkspaceAccessEntry): string => entry.name ?? entry.detail ?? 'Unnamed';

function Who({ entry, failure }: { entry: WorkspaceAccessEntry; failure: string | null }) {
  return (
    <th scope="row">
      {nameOf(entry)}
      {entry.name && entry.detail && <small className="access-sub">{entry.detail}</small>}
      {entry.disabled && (
        <small className="access-sub">
          <Status tone="warn">Disabled: no access while disabled</Status>
        </small>
      )}
      {failure && <small className="field-error">{failure}</small>}
    </th>
  );
}

function RoleSelect({
  who,
  role,
  disabled,
  onChange,
}: {
  who: string;
  role: AccessRole | null;
  disabled: boolean;
  onChange: (role: AccessRole) => void;
}) {
  return (
    <Select
      label={`Role of ${who}`}
      hideLabel
      value={role ?? ''}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value as AccessRole)}
    >
      {role === null && (
        <option value="" disabled>
          None of its own
        </option>
      )}
      {workspaceRoles.map((each) => (
        <option key={each} value={each}>
          {roleLabel[each]}
        </option>
      ))}
    </Select>
  );
}

function EntryRow({ entry, scope }: { entry: WorkspaceAccessEntry; scope: Scope }) {
  const api = useApi();
  const toast = useToast();
  const [removing, setRemoving] = useState(false);
  const { isAdmin } = useAccess();
  const change = useAccessAction(membersChanged(scope.organizationId));
  const params = { ...scope, principalKind: entry.principalKind, principalId: entry.principalId };
  const who = nameOf(entry);
  // Another Admin of the organization is not its Admin's to change; the store refuses it too.
  const fixed = entry.organizationRole === 'admin' && !isAdmin;
  const setRole = (role: AccessRole) =>
    void change
      .run(() => api.putWorkspaceAccess({ params, body: { role } }))
      .then((done) => done && toast.show(`${who} is now ${aRole(role)} here.`));
  return (
    <tr>
      <Who entry={entry} failure={change.failure} />
      <Td data-label="Kind">{kindLabel[entry.principalKind]}</Td>
      <Td data-label="Role">
        <RoleSelect who={who} role={entry.role} disabled={change.busy || fixed} onChange={setRole} />
      </Td>
      <Td data-label="From the organization">{entry.organizationRole ? roleLabel[entry.organizationRole] : 'None'}</Td>
      <Td data-label="Granted" muted>
        {when(entry.grantedAt)}
      </Td>
      <Td className="access-row-actions">
        {entry.role && !fixed && (
          <Button size="sm" variant="text" aria-label={`Remove ${who}`} onClick={() => setRemoving(true)}>
            Remove
          </Button>
        )}
        {removing && (
          <RemoveEntry who={who} entry={entry} params={params} scope={scope} onClose={() => setRemoving(false)} />
        )}
      </Td>
    </tr>
  );
}

function RemoveEntry({
  who,
  entry,
  params,
  scope,
  onClose,
}: {
  who: string;
  entry: WorkspaceAccessEntry;
  params: Scope & { principalKind: PrincipalKind; principalId: string };
  scope: Scope;
  onClose: () => void;
}) {
  const api = useApi();
  const toast = useToast();
  const action = useAccessAction(membersChanged(scope.organizationId));
  const remove = () =>
    void action
      .run(() => api.deleteWorkspaceAccess({ params, body: {} }))
      .then((done) => {
        if (!done) return;
        toast.show(`${who} has no role here any more.`);
        onClose();
      });
  return (
    <ConfirmAction
      title={`Remove ${who}?`}
      action="Remove role"
      busy={action.busy}
      failure={action.failure}
      onConfirm={remove}
      onClose={onClose}
    >
      {entry.organizationRole
        ? `They lose the role given here and keep ${roleLabel[entry.organizationRole]} from the organization.`
        : 'They can no longer open this workspace.'}{' '}
      Their other workspaces are not affected.
    </ConfirmAction>
  );
}
