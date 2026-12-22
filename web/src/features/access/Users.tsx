import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AccessUser } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { useAccess } from '../../app/access.js';
import { queryKeys } from '../../app/queries.js';
import { Badge, Status } from '../../components/Badge.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { Table, Td } from '../../components/Table.js';
import { DefaultRole } from './DefaultRole.js';
import { installationRoleLabel, personName, when } from './format.js';
import { UserDialog } from './UserDialogs.js';
import type { UserChange } from './UserDialogs.js';

const columns = [
  { key: 'user', label: 'User' },
  { key: 'role', label: 'Installation role' },
  { key: 'status', label: 'Status' },
  { key: 'seen', label: 'Last sign-in' },
  { key: 'grants', label: 'Workspace grants', numeric: true },
  { key: 'actions', label: <span className="sr-only">Actions</span> },
];

/** Settings / Installation / Users: everyone who signed in, their roles, and what new users get. */
export function Users() {
  const api = useApi();
  const query = useQuery({
    queryKey: queryKeys.accessUsers,
    queryFn: ({ signal }) => readResult(api.listAccessUsers({ signal })),
  });
  const [change, setChange] = useState<UserChange | null>(null);
  return (
    <div className="access-view">
      <DefaultRole />
      <QueryState query={query} loading={<LoadingState variant="table" rows={4} label="Loading users…" />}>
        {({ items, truncated }) =>
          items.length === 0 ? (
            <EmptyState compact title="Nobody has signed in yet">
              People appear here the first time they sign in through the identity provider.
            </EmptyState>
          ) : (
            <>
              <Table caption="Users" columns={columns} className="access-table" scrollLabel="Users">
                {items.map((user) => (
                  <UserRow key={user.id} user={user} onChange={(kind) => setChange({ kind, user })} />
                ))}
              </Table>
              {truncated && <p className="access-note">Only the first {items.length} users are shown.</p>}
            </>
          )
        }
      </QueryState>
      {change && <UserDialog change={change} onClose={() => setChange(null)} />}
    </div>
  );
}

function UserRow({ user, onChange }: { user: AccessUser; onChange: (kind: UserChange['kind']) => void }) {
  const { me } = useAccess();
  const self = me?.id === user.id;
  const who = personName(user.name, user.email);
  const everywhere = user.installationRole !== 'none';
  return (
    <tr>
      <th scope="row">
        {who}
        {self && <Badge className="access-you">You</Badge>}
        {user.name && user.email && <small className="access-sub">{user.email}</small>}
      </th>
      <Td data-label="Installation role">{installationRoleLabel[user.installationRole]}</Td>
      <Td data-label="Status">
        <Status tone={user.disabled ? 'warn' : 'pass'}>{user.disabled ? 'Disabled' : 'Active'}</Status>
      </Td>
      <Td data-label="Last sign-in" muted>
        {when(user.lastSignInAt)}
      </Td>
      <Td data-label="Workspace grants" numeric>
        {everywhere ? 'All' : user.grantCount}
      </Td>
      <Td className="access-row-actions">
        {user.installationRole !== 'owner' && !self && <UserActions user={user} who={who} onChange={onChange} />}
      </Td>
    </tr>
  );
}

function UserActions({
  user,
  who,
  onChange,
}: {
  user: AccessUser;
  who: string;
  onChange: (kind: UserChange['kind']) => void;
}) {
  const { isOwner } = useAccess();
  const admin = user.installationRole === 'admin';
  return (
    <>
      <Button
        size="sm"
        variant="text"
        aria-label={`${admin ? 'Remove Admin from' : 'Make Admin'} ${who}`}
        onClick={() => onChange(admin ? 'none' : 'admin')}
      >
        {admin ? 'Remove Admin' : 'Make Admin'}
      </Button>
      <Button
        size="sm"
        variant="text"
        aria-label={`${user.disabled ? 'Enable' : 'Disable'} ${who}`}
        onClick={() => onChange(user.disabled ? 'enable' : 'disable')}
      >
        {user.disabled ? 'Enable' : 'Disable'}
      </Button>
      {isOwner && !user.disabled && (
        <Button
          size="sm"
          variant="text"
          aria-label={`Transfer ownership to ${who}`}
          onClick={() => onChange('transfer')}
        >
          Transfer ownership
        </Button>
      )}
    </>
  );
}
