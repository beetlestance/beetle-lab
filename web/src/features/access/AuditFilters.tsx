import { useQueries, useQuery } from '@tanstack/react-query';
import { apiOperations, SELF_AUDITED } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Select } from '../../components/Fields.js';
import { personName } from './format.js';

export interface AuditFilter {
  readonly actorId: string;
  readonly action: string;
  readonly workspaceId: string;
}
export const NO_FILTER: AuditFilter = { actorId: '', action: '', workspaceId: '' };

/** The actions the store records itself; every other change is recorded under its API operation name. */
const STORE_ACTIONS = [
  'cancelOutgrownWork',
  'grant.delete',
  'grant.put',
  'member.remove',
  'member.role',
  'owner.claim',
  'owner.transfer',
  'run.protected_cancel',
  'run.protected_start',
  'run.snapshot_download',
  'service_account.create',
  'service_account.delete',
  'service_account.disable',
  'service_account.enable',
  'service_account.environment_add',
  'service_account.environment_remove',
  'service_account.update',
  'settings.default_role',
  'token.create',
  'token.revoke',
  'user.create',
  'user.disable',
  'user.enable',
  'user.role',
  'user.sign_in',
];
const ACTIONS = [
  ...STORE_ACTIONS,
  ...apiOperations.filter((row) => row.method !== 'GET' && !SELF_AUDITED.has(row.name)).map((row) => row.name),
].sort();

function useActors() {
  const api = useApi();
  const users = useQuery({
    queryKey: queryKeys.accessUsers,
    queryFn: ({ signal }) => readResult(api.listAccessUsers({ signal })),
  });
  const accounts = useQuery({
    queryKey: queryKeys.serviceAccounts,
    queryFn: ({ signal }) => readResult(api.listServiceAccounts({ signal })),
  });
  return [
    ...(users.data?.items ?? []).map((user) => ({ id: user.id, label: personName(user.name, user.email) })),
    ...(accounts.data?.items ?? []).map((account) => ({ id: account.id, label: `${account.name} (service account)` })),
  ];
}

/** Every workspace of the first page of organizations, for the workspace filter. */
function useWorkspaceChoices() {
  const api = useApi();
  const organizations = useQuery({
    queryKey: [...queryKeys.organizations, 'audit'],
    queryFn: ({ signal }) => readResult(api.listOrganizations({ query: { limit: 20 }, signal })),
  });
  const items = organizations.data?.items ?? [];
  const pages = useQueries({
    queries: items.map((organization) => ({
      queryKey: [...queryKeys.workspaces(organization.id), 'audit'],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        readResult(api.listWorkspaces({ params: { organizationId: organization.id }, query: { limit: 100 }, signal })),
    })),
  });
  return pages.flatMap((page, index) =>
    (page.data?.items ?? []).map((workspace) => ({
      id: workspace.id,
      label: items.length > 1 ? `${items[index]!.name} / ${workspace.name}` : workspace.name,
    })),
  );
}

export function AuditFilters({ value, onChange }: { value: AuditFilter; onChange: (next: AuditFilter) => void }) {
  const actors = useActors();
  const workspaces = useWorkspaceChoices();
  return (
    <div className="access-add" role="group" aria-label="Filter the audit log">
      <Select
        label="Who"
        value={value.actorId}
        onChange={(event) => onChange({ ...value, actorId: event.target.value })}
      >
        <option value="">Anyone</option>
        {actors.map((actor) => (
          <option key={actor.id} value={actor.id}>
            {actor.label}
          </option>
        ))}
      </Select>
      <Select
        label="Action"
        value={value.action}
        onChange={(event) => onChange({ ...value, action: event.target.value })}
      >
        <option value="">Any action</option>
        {ACTIONS.map((action) => (
          <option key={action} value={action}>
            {action}
          </option>
        ))}
      </Select>
      <Select
        label="Workspace"
        value={value.workspaceId}
        onChange={(event) => onChange({ ...value, workspaceId: event.target.value })}
      >
        <option value="">Any workspace</option>
        {workspaces.map((workspace) => (
          <option key={workspace.id} value={workspace.id}>
            {workspace.label}
          </option>
        ))}
      </Select>
    </div>
  );
}
