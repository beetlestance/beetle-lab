import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AccessRole, PrincipalKind, WorkspaceAccessEntry } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Select } from '../../components/Fields.js';
import { useToast } from '../../components/Toast.js';
import { personName, workspaceRoleLabel } from './format.js';
import { useAccessAction } from './useAccessAction.js';

type Choice = { id: string; label: string };

/** People (never Owner or Admin) or service accounts not yet granted here. */
function useCandidates(kind: PrincipalKind, granted: readonly WorkspaceAccessEntry[]) {
  const api = useApi();
  const users = useQuery({
    queryKey: queryKeys.accessUsers,
    enabled: kind === 'user',
    queryFn: ({ signal }) => readResult(api.listAccessUsers({ signal })),
  });
  const accounts = useQuery({
    queryKey: queryKeys.serviceAccounts,
    enabled: kind === 'service_account',
    queryFn: ({ signal }) => readResult(api.listServiceAccounts({ signal })),
  });
  const taken = new Set(granted.filter((entry) => entry.principalKind === kind).map((entry) => entry.principalId));
  const choices: Choice[] =
    kind === 'user'
      ? (users.data?.items ?? [])
          .filter((user) => user.installationRole === 'none' && !taken.has(user.id))
          .map((user) => ({
            id: user.id,
            label: personName(user.name, user.email) + (user.name && user.email ? ` (${user.email})` : ''),
          }))
      : (accounts.data?.items ?? [])
          .filter((account) => !taken.has(account.id))
          .map((account) => ({ id: account.id, label: account.name }));
  const query = kind === 'user' ? users : accounts;
  return { choices, loading: query.isPending, failed: query.isError };
}

/** Add one user or service account to the workspace as a Member or Viewer. */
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
  const [role, setRole] = useState<AccessRole>('member');
  const { choices, loading, failed } = useCandidates(kind, granted);
  const action = useAccessAction([queryKeys.workspaceAccess(organizationId, workspaceId), queryKeys.accessUsers]);
  const chosen = choices.find((choice) => choice.id === principal);
  const add = () => {
    if (!chosen) return;
    const params = { organizationId, workspaceId, principalKind: kind, principalId: chosen.id };
    void action
      .run(() => api.putWorkspaceAccess({ params, body: { role } }))
      .then((done) => {
        if (!done) return;
        toast.show(`${chosen.label} is added as a ${workspaceRoleLabel[role]}.`);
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
        <option value="member">Member</option>
        <option value="viewer">Viewer</option>
      </Select>
      <Button variant="primary" type="submit" disabled={!chosen} loading={action.busy} loadingLabel="Adding…">
        Add
      </Button>
      {failed && <Banner tone="danger">The list could not be read. Reload to try again.</Banner>}
      {action.failure && <Banner tone="danger">{action.failure}</Banner>}
    </form>
  );
}
