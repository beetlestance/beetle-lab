/**
 * Decision 078: one gateway per agent, chosen by the journal authority every request about a run already
 * carries. An authority no remote agent owns is the bundled agent's, as are exports and the live pool.
 */
import type { openGateway } from './gateway.js';
import { writtenOffGateway } from './written-off.js';

export type AgentGateway = ReturnType<typeof openGateway>;
/** The remote agent's gateway for this journal, 'revoked', or undefined for the bundled agent. */
export type AgentRoute = (journalAuthority: string) => AgentGateway | 'revoked' | undefined;

export function routedGateway(local: AgentGateway, route: AgentRoute): AgentGateway {
  const writtenOff = writtenOffGateway(local);
  const to = (authority: string) => {
    const remote = route(authority);
    return remote === 'revoked' ? writtenOff : (remote ?? local);
  };
  return Object.freeze({
    capabilities: (signal?: AbortSignal) => local.capabilities(signal),
    capacityPolicy: (authority, change, signal) => local.capacityPolicy(authority, change, signal),
    exportAttempt: (identity) => local.exportAttempt(identity),
    attempt: (identity) => to(identity.journalAuthority).attempt(identity),
    output: (identity) => to(identity.journalAuthority).output(identity),
    liveMetrics: (identity, signal) => to(identity.journalAuthority).liveMetrics(identity, signal),
    liveHistory: (identity, signal) => to(identity.journalAuthority).liveHistory(identity, signal),
    settleOutput: (request, signal) => to(request.retirement.journalAuthority).settleOutput(request, signal),
    retireOutput: (request, signal) => to(request.journalAuthority).retireOutput(request, signal),
    close: () => local.close(),
  } satisfies AgentGateway);
}
