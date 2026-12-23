/**
 * Decision 080: the MCP server, a client of the public API and nothing else. It holds no credential and decides
 * no permission: each request's own bearer goes on to `/api/v2`, where everything is checked.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createLabClient, LabCallError, value } from '@beetle/contracts/api/caller';
import { API_MAXIMUM_JSON_BYTES } from '@beetle/contracts/api';
import { inProcessFetch } from './in-process.js';
import type { Arrival } from './in-process.js';
import { answer, rpcError } from './protocol.js';
import type { Answer, Context } from './protocol.js';
import { waitingCalls } from './waiting.js';

export const MCP_PATH = '/mcp';
/** The headers of the MCP request that its API requests arrive with. */
const CARRIED = ['authorization', 'host', 'origin', 'x-beetle-client'];
/** A forwarder's marks, which may repeat. The API withholds its allowed origin from a relayed request. */
const RELAYED = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'via'];

/** RFC 9728: a 401 says where the metadata is, which is how a client learns to sign in (decision 082). */
function challenge(resourceMetadata: string, request: FastifyRequest): string {
  const invalid = request.headers.authorization === undefined ? '' : ', error="invalid_token"';
  return `Bearer realm="beetle-lab", resource_metadata="${resourceMetadata}"${invalid}`;
}
function send(reply: FastifyReply, outcome: Answer, resourceMetadata: string): FastifyReply {
  reply.header('Cache-Control', 'no-store').code(outcome.status);
  if (outcome.status === 401) reply.header('WWW-Authenticate', challenge(resourceMetadata, reply.request));
  return outcome.body === undefined ? reply.send() : reply.type('application/json').send(outcome.body);
}
/** Undefined when a header that must be single was sent twice. */
function carried(request: FastifyRequest, relay: Relay): Arrival | undefined {
  const headers: Record<string, string> = { [relay.name]: relay.value };
  for (const name of CARRIED) {
    const values = request.raw.headersDistinct[name];
    if (values && values.length > 1) return undefined;
    if (values) headers[name] = values[0]!;
  }
  for (const name of RELAYED) {
    const values = request.raw.headersDistinct[name];
    if (values) headers[name] = values.join(', ');
  }
  return { headers, remoteAddress: request.socket.remoteAddress ?? 'unknown' };
}
/** The request's own refusals, before the API is asked anything. */
function arrivalOf(origin: string, request: FastifyRequest, relay: Relay): Arrival | Answer {
  const sent = request.headers.origin;
  const arrival = carried(request, relay);
  // The protocol requires this check of its own endpoint.
  if (!arrival || (sent !== undefined && sent !== origin)) return rpcError(403, null, -32001, 'Origin not allowed');
  if (!/^bearer /i.test(arrival.headers.authorization ?? ''))
    return rpcError(401, null, -32001, 'A Beetle Lab token is required as a bearer');
  return arrival;
}
function refused(error: unknown): Answer {
  const failure = error instanceof LabCallError ? error.failure : undefined;
  const message = failure?.error?.message ?? 'Request refused';
  return rpcError(failure?.status ?? 502, null, -32001, message, failure?.error);
}
type Waiting = ReturnType<typeof waitingCalls>;
type Admitted = Omit<Context, 'signal'>;
/** Asks the API who is calling: its refusal (bearer, Host, rate limit) is this request's refusal. */
async function admit(
  server: FastifyInstance,
  options: { readonly origin: string; readonly relay: Relay },
  waiting: Waiting,
  request: FastifyRequest,
): Promise<Admitted | Answer> {
  const { origin } = options;
  const arrival = arrivalOf(origin, request, options.relay);
  if ('status' in arrival) return arrival;
  const lab = createLabClient({
    baseUrl: origin,
    fetch: inProcessFetch(server, arrival),
    headers: { authorization: arrival.headers.authorization! },
  });
  try {
    const me = await value(lab.api.getAccessMe());
    return {
      lab,
      permissions: me.tokenPermissions,
      header: (name) => request.raw.headersDistinct[name]?.[0],
      startWaiting: await waiting(arrival.headers.authorization!),
    };
  } catch (error) {
    return refused(error);
  }
}
/** A header this server puts on its own API requests, so the API knows they came through MCP. */
type Relay = { readonly name: string; readonly value: string };
export interface McpOptions {
  /** The configured public origin. */
  readonly externalOrigin: string;
  readonly relay: Relay;
  /** Where the protected resource metadata is. */
  readonly resourceMetadata: string;
}
export function registerMcp(server: FastifyInstance, options: McpOptions): void {
  const origin = new URL(options.externalOrigin).origin;
  const admitted = new WeakMap<FastifyRequest, Context>();
  const waiting = waitingCalls();
  server.route({
    method: 'POST',
    url: MCP_PATH,
    bodyLimit: API_MAXIMUM_JSON_BYTES,
    // Before the body is read, so an unknown caller costs no parsing.
    onRequest: async (request, reply) => {
      // Also fires after a finished reply, when nothing is waiting any more.
      const gone = new AbortController();
      reply.raw.once('close', () => gone.abort());
      const outcome = await admit(server, { origin, relay: options.relay }, waiting, request);
      if ('status' in outcome) return send(reply, outcome, options.resourceMetadata);
      admitted.set(request, { ...outcome, signal: gone.signal });
    },
    errorHandler: (error: { statusCode?: number }, _request, reply) => {
      const status = error.statusCode ?? 500;
      const message = status === 413 ? 'Body limit exceeded' : 'The request could not be read';
      const outcome = rpcError(status, null, status === 500 ? -32603 : -32700, message);
      return send(reply, outcome, options.resourceMetadata);
    },
    handler: async (request, reply) =>
      send(reply, await answer(admitted.get(request)!, request.body), options.resourceMetadata),
  });
  // No sessions and no server-to-client stream, so there is nothing to GET or DELETE.
  const notAllowed = async (_request: FastifyRequest, reply: FastifyReply) =>
    reply.code(405).header('Allow', 'POST').send();
  // Answered before any body is read, whatever the request claims to carry.
  server.route({ method: ['GET', 'DELETE'], url: MCP_PATH, onRequest: notAllowed, handler: notAllowed });
}
