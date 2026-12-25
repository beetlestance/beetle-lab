import type { AccessStore } from '../../../../ports/access.js';
import type { AccessOperation } from './wire.js';

/** The metadata client's access store: each call is one worker operation whose reply the worker already checked. */
export function accessClient(call: (operation: AccessOperation) => Promise<unknown>): AccessStore {
  const c = (command: string, args: Record<string, unknown> = {}): Promise<never> =>
    call({ kind: 'access', command, args }) as Promise<never>;
  const store: AccessStore = {
    authSession: (digest, now) => c('authSession', { digest, now }),
    authToken: (digest, now) => c('authToken', { digest, now }),
    authMachine: (claims, now) => c('authMachine', { claims, now }),
    signIn: (identity, claim, session, now) => c('signIn', { identity, claim, session, now }),
    logout: (digest) => c('logout', { digest }),
    ensureLocalOwner: (now) => c('ensureLocalOwner', { now }),
    dropLocalManage: (now) => c('dropLocalManage', { now }),
    principal: (kind, id) => c('principal', { kind, id }),
    listUsers: () => c('listUsers'),
    patchUser: (actor, userId, change, now) => c('patchUser', { actor, userId, change, now }),
    transferOwnership: (actor, userId, now) => c('transferOwnership', { actor, userId, now }),
    ownerClaimed: () => c('ownerClaimed'),
    listServiceAccounts: () => c('listServiceAccounts'),
    createServiceAccount: (actor, input, id, now) => c('createServiceAccount', { actor, input, id, now }),
    patchServiceAccount: (actor, id, change, now) => c('patchServiceAccount', { actor, id, change, now }),
    deleteServiceAccount: (actor, id, now) => c('deleteServiceAccount', { actor, id, now }),
    listSeenMachines: () => c('listSeenMachines'),
    listWorkspaceAccess: (workspaceId) => c('listWorkspaceAccess', { workspaceId }),
    putGrant: (actor, grant, now) => c('putGrant', { actor, grant, now }),
    deleteGrant: (actor, grant, now) => c('deleteGrant', { actor, grant, now }),
    listMembers: (organizationId) => c('listMembers', { organizationId }),
    addMember: (actor, organizationId, email, change, now) =>
      c('addMember', { actor, organizationId, email, change, now }),
    changeMember: (actor, member, change, now) => c('changeMember', { actor, member, change, now }),
    removeMember: (actor, member, now) => c('removeMember', { actor, member, now }),
    listTokens: (userId) => c('listTokens', { userId }),
    createToken: (actor, token, now) => c('createToken', { actor, token, now }),
    revokeToken: (actor, tokenId, onlyUserId, now) => c('revokeToken', { actor, tokenId, onlyUserId, now }),
    getClient: (id) => c('getClient', { id }),
    createConnection: (actor, connection, now) => c('createConnection', { actor, connection, now }),
    refreshConnection: (refresh, now) => c('refreshConnection', { refresh, now }),
    recordAudit: (actor, entry, now) => c('recordAudit', { actor, entry, now }),
    pruneAudit: (now) => c('pruneAudit', { now }),
    listAudit: (before, limit, filter) => c('listAudit', { before, limit, filter }),
  };
  return Object.freeze(store);
}
