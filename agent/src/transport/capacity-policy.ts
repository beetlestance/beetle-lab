import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requestBody, sendJson } from './json.js';
import { AgentHttpError } from './types.js';
import type { AgentHttpOptions } from './types.js';
import type { RequestWork } from './work.js';

export const CAPACITY_POLICY_ROUTE = '/runner/v1/capacity-policy';

/**
 * Installation-wide live pool request: authenticated, bound to the journal authority header, no
 * organisation scope. The journal owns the decision and receipt; transport only validates shapes.
 */
export function registerCapacityPolicy(
  server: FastifyInstance,
  context: {
    operations: RequestWork;
    request: AgentHttpOptions['capacityPolicy'];
    query: (request: FastifyRequest) => unknown;
  },
): void {
  server.put(CAPACITY_POLICY_ROUTE, async (request, reply) => {
    context.query(request);
    const body = requestBody('CapacityPolicyChange', request.body);
    const service = context.request;
    if (!service) throw new AgentHttpError(503, 'budget_unavailable', 'transport');
    const value = await context.operations.run(() => service(body));
    if (value.receipt.requestId !== body.requestId) throw new AgentHttpError(500, 'invalid_protocol');
    sendJson(reply, 200, 'CapacityPolicyReply', value);
  });
}
