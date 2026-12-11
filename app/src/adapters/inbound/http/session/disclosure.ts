import { BlockList, isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import { ApiFault, OriginRefusal } from '../api-errors.js';
import { loopbackOrigin } from './headers.js';
import type { ExternalOrigin } from './headers.js';

/**
 * How browser requests reach this listener (decision 035).
 * - `socket`: the browser, or a forwarder on the same host, connects directly; the TCP peer decides.
 * - `loopback-proxy`: the listener sits on the private container network behind the bundled
 *   frontend proxy, whose port is published on loopback whenever the origin is loopback
 *   (decision 032). The TCP peer is always that proxy, so it carries no information.
 */
export type SessionIngress = 'socket' | 'loopback-proxy';

/** Any of these means a forwarder relayed the request; they can only withhold, never grant. */
const forwarded = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'via'];

const loopbackRanges = new BlockList();
loopbackRanges.addSubnet('127.0.0.0', 8, 'ipv4');
loopbackRanges.addAddress('::1', 'ipv6');

/** 127.0.0.0/8, ::1 and IPv4-mapped ::ffff:127.x (BlockList maps those). Unparsable is not loopback. */
export function loopbackPeer(address: string | undefined): boolean {
  const family = typeof address === 'string' ? isIP(address) : 0;
  return family !== 0 && loopbackRanges.check(address!, family === 4 ? 'ipv4' : 'ipv6');
}

function relayed(headers: ReadonlyMap<string, readonly string[]>): boolean {
  return forwarded.some((name) => headers.has(name));
}

/**
 * Whether a Host/Origin refusal may name the allowed origin. Only a loopback origin is ever
 * named, only to a loopback peer, and only from the socket or the fixed deployment topology:
 * no request header can make this true.
 */
export function mayNameOrigin(
  request: FastifyRequest,
  headers: ReadonlyMap<string, readonly string[]>,
  origin: ExternalOrigin,
  ingress: SessionIngress,
): boolean {
  if (!loopbackOrigin(origin.origin) || relayed(headers)) return false;
  return ingress === 'loopback-proxy' || loopbackPeer(request.raw.socket?.remoteAddress);
}

/** Replace a Host/Origin refusal with one that names the origin when decision 035 allows it. */
export function originRefusal(
  error: unknown,
  request: FastifyRequest,
  headers: ReadonlyMap<string, readonly string[]>,
  origin: ExternalOrigin,
  ingress: SessionIngress,
): unknown {
  if (!(error instanceof ApiFault) || error.code !== 'forbidden') return error;
  return mayNameOrigin(request, headers, origin, ingress) ? new OriginRefusal(origin.origin) : error;
}
