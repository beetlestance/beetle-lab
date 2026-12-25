import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { AccessUser } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { useAccess } from '../../app/access.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Badge, Status } from '../../components/Badge.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { Table, Td } from '../../components/Table.js';
import { installationRoleLabel, personName, roleLabel, when } from './format.js';
import { GiveAccess } from './GiveAccess.js';
import { UserDialog } from './UserDialogs.js';
import type { UserChange } from './UserDialogs.js';

const columns = [
  { key: 'user', label: 'User' },
  { key: 'role', label: 'Installation role' },
  { key: 'status', label: 'Status' },
  { key: 'seen', label: 'Last sign-in' },
  { key: 'access', label: 'Organizations' },
  { key: 'actions', label: <span className="sr-only">Actions</span> },
];

/** Settings / Installation / Users: everyone who signed in, and who still has no access. */
export function Users() {
  const api = useApi();
  const query = useQuery({
    queryKey: queryKeys.accessUsers,
    queryFn: ({ signal }) => readResult(api.listAccessUsers({ signal })),
  });
  const [change, setChange] = useState<UserChange | null>(null);
  const [giving, setGiving] = useState<AccessUser | null>(null);
  return (
    <div className="access-view">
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
                  <UserRow
                    key={user.id}
                    user={user}
                    onGive={() => setGiving(user)}
                    onChange={(kind) => setChange({ kind, user })}
                  />
                ))}
              </Table>
              {truncated && <p className="access-note">Only the first {items.length} users are shown.</p>}
            </>
          )
        }
      </QueryState>
      {giving && <GiveAccess user={giving} onClose={() => setGiving(null)} />}
      {change && <UserDialog change={change} onClose={() => setChange(null)} />}
    </div>
  );
}

/** The organizations they have a role in, by name; whoever has none is waiting for one. */
function Reach({ user }: { user: AccessUser }) {
  if (user.installationRole !== 'none') return 'All';
  if (user.organizationCount === 0) return <Status tone="warn">No access yet</Status>;
  const more = user.organizationCount - user.organizations.length;
  return (
    <>
      {user.organizations.map(({ id, name, role }) => (
        <span key={id} className="access-organization">
          <Link to={routes.organizationMembers(id)}>{name}</Link>
          <small className="access-sub">{role ? roleLabel[role] : 'Some workspaces'}</small>
        </span>
      ))}
      {more > 0 && <small className="access-sub">and {more} more</small>}
    </>
  );
}

function GiveButton({ who, onGive }: { who: string; onGive: () => void }) {
  return (
    <Button size="sm" variant="text" aria-label={`Give ${who} access`} onClick={onGive}>
      Give access
    </Button>
  );
}

function UserRow({
  user,
  onGive,
  onChange,
}: {
  user: AccessUser;
  onGive: () => void;
  onChange: (kind: UserChange['kind']) => void;
}) {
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
        {user.disabled ? <Status tone="warn">Disabled</Status> : <Status tone="pass">Active</Status>}
      </Td>
      <Td data-label="Last sign-in" muted>
        {when(user.lastSignInAt)}
      </Td>
      <Td data-label="Organizations">
        <Reach user={user} />
      </Td>
      <Td className="access-row-actions">
        {!everywhere && !user.disabled && <GiveButton who={who} onGive={onGive} />}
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
