import { useQuery } from '@tanstack/react-query';
import type { Environment, WorkspaceScope } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';

/** The workspace's environments that still take runs, oldest first. */
export function useEnvironments(scope: WorkspaceScope) {
  const api = useApi();
  const { organizationId, workspaceId } = scope;
  return useQuery({
    queryKey: queryKeys.environments(organizationId, workspaceId),
    queryFn: ({ signal }) => readResult(api.listEnvironments({ params: { organizationId, workspaceId }, signal })),
  });
}
export const serviceNames = (environments: readonly Environment[]): string[] =>
  [...new Set(environments.flatMap((environment) => environment.services.map((entry) => entry.service)))].sort();
export const isProtected = (environment: Pick<Environment, 'confirm' | 'adminsOnly'>): boolean =>
  environment.confirm || environment.adminsOnly;
/** An address that means something only on one machine or its network, such as localhost or a bare host name. */
export function machineAddress(value: string): boolean {
  let host: string;
  try {
    host = new URL(value).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return false;
  }
  if (!host) return false;
  return host === 'host.docker.internal' || host === '::1' || /^127\./.test(host) || !/[.:]/.test(host);
}
