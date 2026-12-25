import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AccessRole, PrincipalKind, WorkspaceAccessEntry } from '@beetle/contracts/api';
import { useAccess } from '../../app/access.js';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Select } from '../../components/Fields.js';
import { useToast } from '../../components/Toast.js';
import { membersChanged } from '../members/data.js';
import { aRole, personName, roleLabel, workspaceRoles } from './format.js';
import { useAccessAction } from './useAccessAction.js';

type Choice = { id: string; label: string };

const nameWith = (name: string | null, email: string | null): string =>
  personName(name, email) + (name && email ? ` (${email})` : '');

/** Everyone the installation knows, for the Owner and its Admins. */
function useKnown(kind: PrincipalKind, enabled: boolean) {
  const api = useApi();
  const users = useQuery({
    queryKey: queryKeys.accessUsers,
    enabled: enabled && kind === 'user',
    queryFn: ({ signal }) => readResult(api.listAccessUsers({ signal })),
  });
  const accounts = useQuery({
    queryKey: queryKeys.serviceAccounts,
    enabled: enabled && kind === 'service_account',
    queryFn: ({ signal }) => readResult(api.listServiceAccounts({ signal })),
  });
  if (kind === 'service_account')
    return { query: accounts, items: (accounts.data?.items ?? []).map(({ id, name }) => ({ id, label: name })) };
  const items = (users.data?.items ?? [])
    .filter((user) => user.installationRole === 'none')
    .map((user) => ({ id: user.id, label: nameWith(user.name, user.email) }));
  return { query: users, items };
}

/** The organization's own members, which is all its Admin may see. */
function useMembers(organizationId: string, kind: PrincipalKind, enabled: boolean) {
  const api = useApi();
  const query = useQuery({
    queryKey: queryKeys.organizationMembers(organizationId),
    enabled,
    queryFn: ({ signal }) => readResult(api.listOrganizationMembers({ params: { organizationId }, signal })),
  });
  const items = (query.data?.items ?? [])
    .filter((member) => member.principalKind === kind && member.role !== 'admin')
    .map((member) => ({ id: member.principalId, label: nameWith(member.name, member.detail) }));
  return { query, items };
}

/** Whoever may be added and has no role here of any kind yet. */
function useCandidates(organizationId: string, kind: PrincipalKind, granted: readonly WorkspaceAccessEntry[]) {
  const { isAdmin } = useAccess();
  const known = useKnown(kind, isAdmin);
  const members = useMembers(organizationId, kind, !isAdmin);
  const { query, items } = isAdmin ? known : members;
  const taken = new Set(granted.filter((entry) => entry.principalKind === kind).map((entry) => entry.principalId));
  const choices: Choice[] = items.filter((choice) => !taken.has(choice.id));
  return { choices, loading: query.isPending, failed: query.isError };
}

/** Add one user or service account to this workspace alone. */
export function AddAccess({
  organizationId,
  workspaceId,
  granted,
}: {
  organizationId: string;
  workspaceId: string;
  granted: readonly WorkspaceAccessEntry[];
}) {
  const api = useApi();
  const toast = useToast();
  const [kind, setKind] = useState<PrincipalKind>('user');
  const [principal, setPrincipal] = useState('');
  const [role, setRole] = useState<AccessRole>('viewer');
  const { choices, loading, failed } = useCandidates(organizationId, kind, granted);
  const action = useAccessAction(membersChanged(organizationId));
  const chosen = choices.find((choice) => choice.id === principal);
  const add = () => {
    if (!chosen) return;
    const params = { organizationId, workspaceId, principalKind: kind, principalId: chosen.id };
    void action
      .run(() => api.putWorkspaceAccess({ params, body: { role } }))
      .then((done) => {
        if (!done) return;
        toast.show(`${chosen.label} is now ${aRole(role)} here.`);
        setPrincipal('');
      });
  };
  return (
    <form
      className="access-add"
      aria-label="Add access"
      onSubmit={(event) => {
        event.preventDefault();
        add();
      }}
    >
      <Select
        label="Add a"
        value={kind}
        onChange={(event) => {
          setKind(event.target.value as PrincipalKind);
          setPrincipal('');
        }}
      >
        <option value="user">User</option>
        <option value="service_account">Service account</option>
      </Select>
      <Select
        label={kind === 'user' ? 'User' : 'Service account'}
        value={principal}
        loading={loading}
        placeholder={choices.length ? 'Choose…' : 'Nobody left to add'}
        onChange={(event) => setPrincipal(event.target.value)}
      >
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </Select>
      <Select label="Role" value={role} onChange={(event) => setRole(event.target.value as AccessRole)}>
        {workspaceRoles.map((each) => (
          <option key={each} value={each}>
            {roleLabel[each]}
          </option>
        ))}
      </Select>
      <Button variant="primary" type="submit" disabled={!chosen} loading={action.busy} loadingLabel="Adding…">
        Add
      </Button>
      {failed && <Banner tone="danger">The list could not be read. Reload to try again.</Banner>}
      {action.failure && <Banner tone="danger">{action.failure}</Banner>}
    </form>
  );
}
