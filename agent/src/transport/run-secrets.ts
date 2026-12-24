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
  const path = '/runner/v1/attempts/:attemptId/secrets';
  const attempt = (request: FastifyRequest) => {
    context.query(request);
    const key = context.identity.key(request);
    if (key.generation !== 1) throw new AgentHttpError(409, 'conflicting_digest');
    return key;
  };
  server.put(path, { bodyLimit: SECRET_TRANSFER_BYTES }, async (request, reply) => {
    secrets.put(attempt(request), body(request.body));
    return reply.code(200).type('application/json; charset=utf-8').send('{}');
  });
  // Says only whether this agent still has them, so the backend sends them again after a restart and not otherwise.
  server.get(path, async (request, reply) =>
    reply
      .code(200)
      .type('application/json; charset=utf-8')
      .send(JSON.stringify({ held: secrets.has(attempt(request)) })),
  );
}
