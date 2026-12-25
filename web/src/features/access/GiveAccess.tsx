import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { AccessUser, OrganizationRole } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { Select } from '../../components/Fields.js';
import { useToast } from '../../components/Toast.js';
import { membersChanged } from '../members/data.js';
import { aRole, organizationRoles, personName, roleHelp, roleLabel } from './format.js';
import { useAccessAction } from './useAccessAction.js';

function RoleSelect({ value, onChange }: { value: OrganizationRole; onChange: (role: OrganizationRole) => void }) {
  return (
    <Select
      label="Role"
      value={value}
      hint={roleHelp[value]}
      onChange={(event) => onChange(event.target.value as OrganizationRole)}
    >
      {organizationRoles.map((role) => (
        <option key={role} value={role}>
          {roleLabel[role]}
        </option>
      ))}
    </Select>
  );
}

/** Gives someone a role on a whole organization straight from the Users list (decision 100). */
export function GiveAccess({ user, onClose }: { user: AccessUser; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const [organizationId, setOrganizationId] = useState('');
  const [role, setRole] = useState<OrganizationRole>('viewer');
  const action = useAccessAction(membersChanged(organizationId));
  const organizations = useQuery({
    queryKey: [...queryKeys.organizations, 'give-access'],
    queryFn: ({ signal }) => readResult(api.listOrganizations({ query: { limit: 100 }, signal })),
  });
  const items = organizations.data?.items ?? [];
  const who = personName(user.name, user.email);
  const give = () => {
    const params = { organizationId, principalKind: 'user' as const, principalId: user.id };
    void action
      .run(() => api.patchOrganizationMember({ params, body: { role } }))
      .then((done) => {
        if (!done) return;
        const name = items.find((item) => item.id === organizationId)?.name ?? 'the organization';
        toast.show(`${who} is now ${aRole(role)} of ${name}.`);
        onClose();
      });
  };
  return (
    <Dialog
      title={`Give ${who} access`}
      onClose={onClose}
      dismissible={!action.busy}
      description="The role holds in every workspace of the organization and replaces the one they have on it now."
      actions={
        <>
          <Button variant="text" disabled={action.busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!organizationId}
            loading={action.busy}
            loadingLabel="Saving…"
            onClick={give}
          >
            Give access
          </Button>
        </>
      }
    >
      <div className="access-form">
        <Select
          label="Organization"
          value={organizationId}
          loading={organizations.isPending}
          placeholder={items.length ? 'Choose…' : 'There is no organization yet'}
          error={organizations.isError ? 'The organizations could not be read.' : undefined}
          onChange={(event) => setOrganizationId(event.target.value)}
        >
          {items.map((organization) => (
            <option key={organization.id} value={organization.id}>
              {organization.name}
            </option>
          ))}
        </Select>
        <RoleSelect value={role} onChange={setRole} />
        {organizationId && (
          <p className="access-note">
            For single workspaces only, use the organization’s{' '}
            <Link to={routes.organizationMembers(organizationId)}>Members</Link>.
          </p>
        )}
        {action.failure && <Banner tone="danger">{action.failure}</Banner>}
      </div>
    </Dialog>
  );
}
