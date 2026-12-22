import { createHash } from 'node:crypto';
import { captureOutputRetirementReply, outputRetirementDigest } from '@beetle/contracts/output-retirement';
import { captureSettlementReply, settlementRequestDigest } from '@beetle/contracts/output-settlement';
import type { openGateway } from './gateway.js';

type AgentGateway = ReturnType<typeof openGateway>;

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const gone = () => Promise.resolve({ ok: false as const, error: { kind: 'transport' as const } });
/** Stands for every identity a revoked agent would have reported about its own copy. */
const WRITTEN_OFF = digest('beetle-lab.revoked-agent.written-off');

/**
 * Decision 078: a revoked agent is never asked again. Its copy of a run's files is written off, so
 * a release or a deletion of them finishes here instead of waiting for a reply that cannot come.
 * Everything else about its runs fails as unreachable.
 */
export function writtenOffGateway(local: AgentGateway): AgentGateway {
  const unreachable = <T extends object>() =>
    new Proxy({} as T, { get: (_, name) => (typeof name === 'string' && name !== 'then' ? gone : undefined) });
  return Object.freeze({
    capabilities: gone,
    capacityPolicy: gone,
    exportAttempt: (identity) => local.exportAttempt(identity),
    attempt: () => unreachable(),
    output: () => unreachable(),
    liveMetrics: gone,
    liveHistory: gone,
    retireOutput: (request) => {
      const { version, purpose, organizationId, workspaceId, attemptId, journalAuthority } = request;
      const { runId, deletionId, generation, intentDigest, deletionVersion } = request;
      const reply = {
        ...{ version, purpose, organizationId, workspaceId, attemptId, journalAuthority },
        ...{ runId, deletionId, generation, intentDigest, deletionVersion },
        retirementVersion: 1,
        requestDigest: outputRetirementDigest(request, digest),
        state: 'cleaned',
        namespaceIdentity: WRITTEN_OFF,
        preparationIdentity: WRITTEN_OFF,
        cleanupReceiptDigest: WRITTEN_OFF,
      };
      return Promise.resolve({ ok: true as const, value: captureOutputRetirementReply(reply, request, digest) });
    },
    settleOutput: (request) => {
      const reply = {
        version: 1,
        state: 'settled',
        requestDigest: settlementRequestDigest(request, digest),
        cleanupReplyDigest: request.cleanupReplyDigest,
        tombstoneDigest: WRITTEN_OFF,
        chargedBytes: 4096,
      };
      return Promise.resolve({ ok: true as const, value: captureSettlementReply(reply, request, digest) });
    },
    close: () => local.close(),
  } satisfies AgentGateway);
}
