import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { OrganizationMemberList } from '@beetle/contracts/api';
import { useAccess } from '../../app/access.js';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { Table } from '../../components/Table.js';
import { AddMember } from './AddMember.js';
import type { Open } from './data.js';
import { MemberRow } from './MemberRow.js';
import { RemoveMember } from './RemoveMember.js';
import { WorkspacesDialog } from './WorkspacesDialog.js';
import '../access/access.css';
import './members.css';

const columns = [
  { key: 'who', label: 'Who' },
  { key: 'role', label: 'Role' },
  { key: 'workspaces', label: 'Workspaces' },
  { key: 'seen', label: 'Last seen' },
  { key: 'actions', label: <span className="sr-only">Actions</span> },
];

/** Decision 100: who may use one organization, and as what. For its Admins. */
export function Members({ organizationId }: { organizationId: string }) {
  const { administers, ready } = useAccess();
  return (
    <section className="content-section access-view">
      <p className="access-note">
        <Link to={routes.organization(organizationId)}>Back to the organization</Link>
      </p>
      <h1>Members</h1>
      {administers(organizationId) ? (
        <MemberList organizationId={organizationId} />
      ) : ready ? (
        <EmptyState compact title="Only the organization’s Admins manage members">
          Ask one if you need a different role here.
        </EmptyState>
      ) : (
        <LoadingState label="Checking your access…" />
      )}
    </section>
  );
}

function MemberList({ organizationId }: { organizationId: string }) {
  const api = useApi();
  const { isAdmin } = useAccess();
  const query = useQuery({
    queryKey: queryKeys.organizationMembers(organizationId),
    queryFn: ({ signal }) => readResult(api.listOrganizationMembers({ params: { organizationId }, signal })),
  });
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      <p className="access-note">
        Everyone signs in through your identity provider and sees nothing until they have a role. A role here holds in
        every workspace of the organization, later ones too; a single workspace can give more.
        {!isAdmin && ' Only the Owner or an installation Admin gives, changes or removes the Admin role.'}
      </p>
      <div className="access-toolbar">
        <Button variant="primary" onClick={() => setOpen({ kind: 'add' })}>
          Add member
        </Button>
      </div>
      <QueryState query={query} loading={<LoadingState variant="table" rows={4} label="Loading members…" />}>
        {(data) => <Listing organizationId={organizationId} data={data} open={setOpen} />}
      </QueryState>
      {open?.kind === 'add' && <AddMember organizationId={organizationId} onClose={close} />}
      {open?.kind === 'remove' && <RemoveMember organizationId={organizationId} member={open.member} onClose={close} />}
      {open?.kind === 'workspaces' && (
        <WorkspacesDialog
          organizationId={organizationId}
          member={open.member}
          chosenOnly={open.chosenOnly}
          onClose={close}
        />
      )}
    </>
  );
}

function Listing({
  organizationId,
  data,
  open,
}: {
  organizationId: string;
  data: OrganizationMemberList;
  open: (next: Open) => void;
}) {
  if (data.items.length === 0)
    return (
      <EmptyState compact title="Nobody has been added yet">
        Until then only the Owner and installation Admins, who are not listed here, can open this organization.
      </EmptyState>
    );
  return (
    <>
      <Table caption="Members" columns={columns} className="access-table" scrollLabel="Members">
        {data.items.map((member) => (
          <MemberRow
            key={`${member.principalKind}/${member.principalId}`}
            organizationId={organizationId}
            member={member}
            open={open}
          />
        ))}
      </Table>
      {data.truncated && (
        <p className="access-note">There are more members, or more roles on single workspaces, than are shown.</p>
      )}
      <p className="access-note">The Owner and installation Admins can open every organization and are not listed.</p>
    </>
  );
}
