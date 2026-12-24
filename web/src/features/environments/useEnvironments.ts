import { useQuery } from '@tanstack/react-query';
import type { Environment, WorkspaceEnvironment, WorkspaceScope } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';

/** The organisation's environments that still take runs, oldest first. */
export function useOrganizationEnvironments(organizationId: string) {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.organizationEnvironments(organizationId),
    queryFn: ({ signal }) => readResult(api.listEnvironments({ params: { organizationId }, signal })),
  });
}
/** The same environments with what this workspace sets for each. */
export function useWorkspaceEnvironments(scope: WorkspaceScope) {
  const api = useApi();
  const { organizationId, workspaceId } = scope;
  return useQuery({
    queryKey: queryKeys.environments(organizationId, workspaceId),
    queryFn: ({ signal }) =>
      readResult(api.listWorkspaceEnvironments({ params: { organizationId, workspaceId }, signal })),
  });
}
export const environmentsOf = (items: readonly WorkspaceEnvironment[] | undefined): Environment[] =>
  (items ?? []).map((item) => item.environment);
export const isProtected = ({ type, confirm }: Pick<Environment, 'type' | 'confirm'>): boolean =>
  type === 'prod' || (type === 'stage' && confirm);
export const typeText: Record<Environment['type'], string> = { local: 'Local', stage: 'Stage', prod: 'Prod' };
/** The secrets stored for one environment as this person sees them; a workspace's page and suites add its own. */
export function secretsQuery(api: ReturnType<typeof useApi>, environment: Environment, workspace?: WorkspaceScope) {
  const organizationId = environment.scope.organizationId;
  const environmentId = environment.id;
  return {
    queryKey: [...queryKeys.organization(organizationId), 'secrets', environmentId, workspace?.workspaceId ?? ''],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      readResult(
        workspace
          ? api.listWorkspaceSecrets({
              params: { organizationId, workspaceId: workspace.workspaceId, environmentId },
              signal,
            })
          : api.listEnvironmentSecrets({ params: { organizationId, environmentId }, signal }),
      ),
  };
}
