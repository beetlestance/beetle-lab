import type { ApiOperation } from '../generated/operations.js';
import type { SecretList, SecretSummary, SettingsScope } from '../generated/types.js';
import type { PreparedInput } from './input.js';

/**
 * Decision 088: a secret's rows carry no scope of their own. A list is bound to the route's owner and environment, a
 * single reply to the name asked for. Undefined: not a secret reply.
 */
export function secretOwnership(
  operation: ApiOperation,
  input: PreparedInput,
  value: unknown,
  route: SettingsScope,
): boolean | undefined {
  if (operation.response === 'SecretSummary') return (value as SecretSummary).name === input.params.secretName;
  if (operation.response !== 'SecretList') return undefined;
  const { scope, environmentId } = value as SecretList;
  const owners = (owner: SettingsScope) =>
    owner.kind === 'installation'
      ? ''
      : `${owner.organizationId}/${owner.kind === 'workspace' ? owner.workspaceId : ''}`.toLowerCase();
  return (
    scope.kind === route.kind &&
    owners(scope) === owners(route) &&
    environmentId.toLowerCase() === input.params.environmentId!.toLowerCase()
  );
}
