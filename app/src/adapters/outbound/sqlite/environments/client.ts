import type { SecretStore } from '../../../../ports/secrets.js';
import type { EnvironmentStore } from '../../../../ports/environments.js';
import type { EnvironmentOperation } from './limits.js';

/** The metadata client's environment store: each call is one worker operation. */
/** Secrets travel the same way; only ciphertext and names ever cross the worker. */
export function secretClient(call: (operation: EnvironmentOperation) => Promise<unknown>): SecretStore {
  const c = (command: string, args: Record<string, unknown>): Promise<never> =>
    call({ kind: 'environments', command, args }) as Promise<never>;
  return Object.freeze<SecretStore>({
    list: (scope, id) => c('listSecrets', { scope, id }),
    set: (id, change) => c('setSecret', { id, change }),
    remove: (id, change) => c('deleteSecret', { id, change }),
    sealed: (organizationId, ids) => c('sealedSecrets', { organizationId, ids }),
    useKey: (keyId) => c('useSecretKey', { keyId }),
    count: () => c('countSecrets', {}),
  });
}
export function environmentClient(call: (operation: EnvironmentOperation) => Promise<unknown>): EnvironmentStore {
  const c = (command: string, args: Record<string, unknown>): Promise<never> =>
    call({ kind: 'environments', command, args }) as Promise<never>;
  const store: EnvironmentStore = {
    list: (scope) => c('list', { scope }),
    get: (scope, id) => c('get', { scope, id }),
    create: (id, request) => c('create', { id, request }),
    update: (id, request) => c('update', { id, request }),
    archive: (id, request) => c('archive', { id, request }),
    listWorkspace: (scope) => c('listWorkspace', { scope }),
    putWorkspaceValues: (id, request) => c('putWorkspace', { id, request }),
    getLocalValues: (scope, id) => c('getLocal', { scope, id }),
    putLocalValues: (id, request) => c('putLocal', { id, request }),
  };
  return Object.freeze(store);
}
