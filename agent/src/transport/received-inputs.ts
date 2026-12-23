import type { Readable } from 'node:stream';
import { INPUT_PIECE_BYTES, transferList } from '@beetle/contracts/agent-link';
import type { TransferInput } from '@beetle/contracts/agent-link';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ReceiveError } from '../received-inputs/index.js';
import type { ReceivedInputs } from '../received-inputs/index.js';
import { decimal } from './auth.js';
import type { RequestIdentity } from './request-identity.js';
import { AgentHttpError } from './types.js';

const ROUTE = '/runner/v1/attempts/:attemptId/inputs';
const refusals = {
  space: () => new AgentHttpError(429, 'budget_unavailable', 'transport'),
  busy: () => new AgentHttpError(503, 'execution_lost', 'transport'),
  closed: () => new AgentHttpError(503, 'execution_lost', 'transport'),
  unlisted: () => new AgentHttpError(409, 'conflicting_digest'),
  oversize: () => new AgentHttpError(413, 'invalid_config'),
  torn: () => new AgentHttpError(400, 'invalid_config'),
} as const;
function refused(error: unknown): never {
  if (error instanceof ReceiveError) throw refusals[error.reason]();
  throw error;
}
function listed(body: unknown): TransferInput[] {
  try {
    return transferList(body);
  } catch {
    throw new AgentHttpError(400, 'invalid_config');
  }
}
const answer = (reply: FastifyReply, value: object) =>
  reply.code(200).type('application/json; charset=utf-8').send(JSON.stringify(value));

/** The two requests that bring a run's inputs ahead of its offer; only a remote agent has them (decision 078). */
export function registerReceivedInputs(
  server: FastifyInstance,
  context: {
    inputs: ReceivedInputs | undefined;
    identity: RequestIdentity;
    query: (request: FastifyRequest) => unknown;
  },
): void {
  const inputs = context.inputs;
  if (!inputs) return;
  const run = (request: FastifyRequest) => {
    context.query(request);
    const key = context.identity.key(request);
    if (key.generation !== 1) throw new AgentHttpError(409, 'conflicting_digest');
    return key;
  };
  server.addHook('onReady', () => inputs.start());
  server.addHook('preClose', () => inputs.close());
  server.post(ROUTE, async (request, reply) => {
    return answer(reply, await inputs.list(run(request), listed(request.body)).catch(refused));
  });
  void server.register(async (scope) => {
    // The body is written to disk as it arrives, never held in memory.
    scope.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload));
    scope.put(`${ROUTE}/:position/:offset`, async (request, reply) => {
      // Fastify leaves the limit of a streamed body to its reader; a declared length is refused before any of it.
      if (Number(request.headers['content-length'] ?? 0) > INPUT_PIECE_BYTES) refused(new ReceiveError('oversize'));
      const { position, offset } = request.params as { position?: unknown; offset?: unknown };
      const [at, from] = [decimal(position, 0), decimal(offset, 0)];
      await inputs.receive(run(request), at, from, request.body as Readable).catch(refused);
      return answer(reply, {});
    });
  });
}
