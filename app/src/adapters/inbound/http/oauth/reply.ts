import type { FastifyReply, FastifyRequest } from 'fastify';
import { requestHeaders, singleHeader } from '../session/headers.js';
import type { OAuthAddresses } from './addresses.js';

/** An OAuth error reply (RFC 6749 section 5.2): a fixed code and sentence, never a value that was sent. */
export function oauthError(reply: FastifyReply, status: number, error: string, description: string): FastifyReply {
  return reply.code(status).header('Cache-Control', 'no-store').send({ error, error_description: description });
}
/**
 * The same Host rule as the API: a proxy on the way rewrites it to the external origin's. A browser on another site
 * may not post here; MCP clients send no Origin.
 */
export function expectedSource(request: FastifyRequest, addresses: OAuthAddresses): boolean {
  const headers = requestHeaders(request);
  if (singleHeader(headers, 'host') !== new URL(addresses.site).host) return false;
  const origin = singleHeader(headers, 'origin');
  return origin === undefined || origin === addresses.site || origin === addresses.issuer;
}
/** Each parameter at most once (RFC 6749 section 3.1); undefined when one repeats. */
export function parameters(text: string): ReadonlyMap<string, string> | undefined {
  const found = new Map<string, string>();
  for (const [name, value] of new URLSearchParams(text)) {
    if (found.has(name)) return undefined;
    found.set(name, value);
  }
  return found;
}
