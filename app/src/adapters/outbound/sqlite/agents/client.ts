import type { AgentStore } from '../../../../ports/agents.js';
import type { AgentOperation } from './limits.js';

/** The metadata client's agent store: each call is one worker operation. */
export function agentClient(call: (operation: AgentOperation) => Promise<unknown>): AgentStore {
  const c = (command: string, args: Record<string, unknown> = {}): Promise<never> =>
    call({ kind: 'agents', command, args }) as Promise<never>;
  const store: AgentStore = {
    list: () => c('list'),
    get: (id) => c('get', { id }),
    revokedAuthorities: () => c('revokedAuthorities'),
    create: (input) => c('create', { input }),
    pending: (tokenDigest, now) => c('pending', { tokenDigest, now }),
    enrol: (input) => c('enrol', { input }),
    credential: (id) => c('credential', { id }),
    rotateKey: (id, publicKey, now) => c('rotateKey', { id, publicKey, now }),
    seen: (id, release, now) => c('seen', { id, release, now }),
    update: (id, change) => c('update', { id, change }),
    revoke: (id, now) => c('revoke', { id, now }),
    requirement: (scopeId) => c('requirement', { scopeId }),
    personalAllowed: (workspaceId) => c('personalAllowed', { workspaceId }),
    putPersonalAllowed: (workspaceId, allowed) => c('putPersonalAllowed', { workspaceId, allowed }),
    putRequirement: (input) => c('putRequirement', { input }),
    runAgent: (input) => c('runAgent', { input }),
    runHost: (input) => c('runHost', { input }),
  };
  return Object.freeze(store);
}
