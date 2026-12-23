import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';
import { transaction } from '../transaction.js';
import type { AgentOperation } from './limits.js';
import { personalAgentsAllowed } from './demand.js';
import * as hosts from './run-host.js';
import * as records from './records.js';
import * as revocation from './revoke.js';

export { agentOperation, captureAgentOperation, captureAgentReply, AGENT_REPLY_BYTES } from './wire.js';
export type { AgentOperation } from './limits.js';

type Args = Record<string, unknown>;
type Handler = (db: SqlConnection, a: Args) => unknown;
const as = <T>(value: unknown) => value as T;
const handlers: Record<string, Handler> = {
  list: (db) => records.listAgents(db),
  get: (db, a) => records.getAgent(db, as(a.id)),
  revokedAuthorities: (db) => records.revokedAuthorities(db),
  create: (db, a) => records.createAgent(db, as(a.input)),
  pending: (db, a) => records.pendingAgent(db, as(a.tokenDigest), as(a.now)),
  enrol: (db, a) => records.enrolAgent(db, as(a.input)),
  credential: (db, a) => records.agentCredential(db, as(a.id)),
  rotateKey: (db, a) => records.rotateKey(db, as(a.id), as(a.publicKey), as(a.now)),
  seen: (db, a) => records.seenAgent(db, as(a.id), as(a.release), as(a.now)),
  update: (db, a) => records.updateAgent(db, as(a.id), as(a.change)),
  revoke: (db, a) => revocation.revokeAgent(db, as(a.id), as(a.now)),
  requirement: (db, a) => revocation.requirement(db, as(a.scopeId)),
  personalAllowed: (db, a) => personalAgentsAllowed(db, as(a.workspaceId)),
  putPersonalAllowed: (db, a) => revocation.putPersonalAgents(db, as(a.workspaceId), as(a.allowed)),
  putRequirement: (db, a) => revocation.putRequirement(db, as(a.input)),
  runAgent: (db, a) => hosts.runAgent(db, as(a.input)),
  runHost: (db, a) => hosts.runHost(db, as(a.input)),
};

/** Decision 078: one transaction a command. */
export function executeAgents(db: SqlConnection, operation: AgentOperation): unknown {
  const handler = handlers[operation.command];
  if (!handler) throw new StorageError('invalid_input');
  return transaction(db, () => handler(db, operation.args as Record<string, never>) ?? null);
}
