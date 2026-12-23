import type { FastifyInstance } from 'fastify';

/** What the MCP request itself arrived with; the inner API request arrives with exactly the same. */
export interface Arrival {
  readonly remoteAddress: string;
  /** Host, Origin, the proxy's client address and the bearer, as received. Never a cookie. */
  readonly headers: Readonly<Record<string, string>>;
}
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function replyHeaders(input: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input))
    if (typeof value === 'string' || typeof value === 'number') headers[name] = String(value);
  return headers;
}
type Outgoing = { method: (typeof METHODS)[number]; url: string; payload?: string | Buffer };

/** Only the path and query are taken, and only under `/api/v2/`: the bearer cannot leave, or loop back to `/mcp`. */
function outgoing(input: Parameters<typeof fetch>[0], init: RequestInit): Outgoing {
  const url = new URL(input instanceof Request ? input.url : input);
  const method = METHODS.find((name) => name === (init.method ?? 'GET'));
  if (!method || !url.pathname.startsWith('/api/v2/')) throw new TypeError('Not an API request');
  const body = init.body ?? undefined;
  const target = { method, url: url.pathname + url.search };
  if (body === undefined) return target;
  if (typeof body === 'string') return { ...target, payload: body };
  if (body instanceof Uint8Array) return { ...target, payload: Buffer.from(body) };
  throw new TypeError('Unsupported request body');
}
/**
 * A `fetch` that hands the request to this server's own HTTP pipeline, so every hook an outside caller meets
 * runs: Host and Origin, the bearer, permissions, rate limits, body limits, admission and audit.
 */
export function inProcessFetch(server: FastifyInstance, arrival: Arrival): typeof fetch {
  return async (input, init = {}) => {
    const reply = await server.inject({
      ...outgoing(input, init),
      headers: { ...(init.headers as Record<string, string> | undefined), ...arrival.headers },
      remoteAddress: arrival.remoteAddress,
    });
    const content = reply.statusCode === 204 ? null : new Uint8Array(reply.rawPayload);
    return new Response(content, { status: reply.statusCode, headers: replyHeaders(reply.headers) });
  };
}
