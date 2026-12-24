import { runSecrets, SECRET_TRANSFER_BYTES } from '@beetle/contracts/agent-link';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { RunSecrets } from '../run-secrets/index.js';
import type { RequestIdentity } from './request-identity.js';
import { AgentHttpError } from './types.js';

function body(value: unknown) {
  try {
    return runSecrets(value);
  } catch {
    throw new AgentHttpError(400, 'invalid_config');
  }
}
/** Decision 088: the stored secrets of one attempt, sent ahead of its offer. No reply or error repeats them. */
export function registerRunSecrets(
  server: FastifyInstance,
  context: { secrets: RunSecrets | undefined; identity: RequestIdentity; query: (request: FastifyRequest) => unknown },
): void {
  const secrets = context.secrets;
  if (!secrets) return;
  server.put('/runner/v1/attempts/:attemptId/secrets', { bodyLimit: SECRET_TRANSFER_BYTES }, async (request, reply) => {
    context.query(request);
    const key = context.identity.key(request);
    if (key.generation !== 1) throw new AgentHttpError(409, 'conflicting_digest');
    secrets.put(key, body(request.body));
    return reply.code(200).type('application/json; charset=utf-8').send('{}');
  });
}
