import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PrincipalKind } from '@beetle/contracts/api';
import { useAccess } from '../../app/access.js';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { Select, TextInput } from '../../components/Fields.js';
import { useToast } from '../../components/Toast.js';
import { organizationRoles, roleHelp, roleLabel } from '../access/format.js';
import { useAccessAction } from '../access/useAccessAction.js';
import { CHANGED_AT_ONCE, changedPicks, membersChanged } from './data.js';
import type { Choice, Picks } from './data.js';
import { WorkspacePicks } from './WorkspacePicks.js';

const words = {
  conflict: 'They are already a member. Change their role in the list.',
  missing: 'Nobody who can be added has signed in with that email. They need to sign in to Beetle Lab once first.',
};

/** Registered accounts are the installation's to list, so only its Admins first add one here. */
function AccountSelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const api = useApi();
  const accounts = useQuery({
    queryKey: queryKeys.serviceAccounts,
    queryFn: ({ signal }) => readResult(api.listServiceAccounts({ signal })),
  });
  const items = accounts.data?.items ?? [];
  return (
    <Select
      label="Service account"
      value={value}
      loading={accounts.isPending}
      placeholder={items.length ? 'Choose…' : 'None is registered'}
      onChange={(event) => onChange(event.target.value)}
      error={accounts.isError ? 'The accounts could not be read.' : undefined}
    >
      {items.map((account) => (
        <option key={account.id} value={account.id}>
          {account.name}
        </option>
      ))}
    </Select>
  );
}

function RoleSelect({
  kind,
  value,
  onChange,
}: {
  kind: PrincipalKind;
  value: Choice;
  onChange: (role: Choice) => void;
}) {
  const { isAdmin } = useAccess();
  const offered = organizationRoles.filter((role) => role !== 'admin' || (isAdmin && kind === 'user'));
  return (
    <Select
      label="Role"
      value={value}
      hint={value === 'chosen' ? 'A role on each workspace you pick, and nothing else.' : roleHelp[value]}
      onChange={(event) => onChange(event.target.value as Choice)}
    >
      {offered.map((role) => (
        <option key={role} value={role}>
          {roleLabel[role]}
        </option>
      ))}
      <option value="chosen">Chosen workspaces</option>
    </Select>
  );
}

function useAdd(organizationId: string, onClose: () => void) {
  const api = useApi();
  const toast = useToast();
  const [kind, setKind] = useState<PrincipalKind>('user');
  const [who, setWho] = useState('');
  const [role, setRole] = useState<Choice>('viewer');
  const [picks, setPicks] = useState<Picks>({});
  const action = useAccessAction(membersChanged(organizationId), words);
  const workspaces = changedPicks({}, picks);
  const picked = role !== 'chosen' || (workspaces.length > 0 && workspaces.length <= CHANGED_AT_ONCE);
  const add = () => {
    const change = role === 'chosen' ? { workspaces } : { role };
    void action
      .run(() =>
        kind === 'user'
          ? api.addOrganizationMember({ params: { organizationId }, body: { email: who.trim(), ...change } })
          : api.patchOrganizationMember({
              params: { organizationId, principalKind: kind, principalId: who },
              body: change,
            }),
      )
      .then((done) => {
        if (!done) return;
        toast.show('The member is added.');
        onClose();
      });
  };
  const switchKind = (next: PrincipalKind) => {
    setKind(next);
    setWho('');
    if (role === 'admin') setRole('viewer');
    action.clear();
  };
  return { kind, switchKind, who, setWho, role, setRole, picks, setPicks, action, add, ready: !!who.trim() && picked };
}

/** Adds someone who has signed in once, by their exact email. Lab sends no mail and keeps no invitations. */
export function AddMember({ organizationId, onClose }: { organizationId: string; onClose: () => void }) {
  const { isAdmin } = useAccess();
  const form = useAdd(organizationId, onClose);
  const { kind, action } = form;
  return (
    <Dialog
      title="Add member"
      onClose={onClose}
      dismissible={!action.busy}
      description="They need to have signed in to Beetle Lab once. Beetle Lab sends no mail."
      actions={
        <>
          <Button variant="text" disabled={action.busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!form.ready}
            loading={action.busy}
            loadingLabel="Adding…"
            onClick={form.add}
          >
            Add
          </Button>
        </>
      }
    >
      <div className="access-form">
        {isAdmin && (
          <Select label="Add a" value={kind} onChange={(event) => form.switchKind(event.target.value as PrincipalKind)}>
            <option value="user">Person</option>
            <option value="service_account">Service account</option>
          </Select>
        )}
        {kind === 'user' ? (
          <TextInput
            label="Email"
            type="email"
            hint="The exact email they sign in with."
            value={form.who}
            autoComplete="off"
            onChange={(event) => form.setWho(event.target.value)}
          />
        ) : (
          <AccountSelect value={form.who} onChange={form.setWho} />
        )}
        <RoleSelect kind={kind} value={form.role} onChange={form.setRole} />
        {form.role === 'chosen' && (
          <WorkspacePicks organizationId={organizationId} whole={null} picks={form.picks} onChange={form.setPicks} />
        )}
        {action.failure && <Banner tone="danger">{action.failure}</Banner>}
      </div>
    </Dialog>
  );
}
