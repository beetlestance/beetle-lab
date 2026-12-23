import { randomUUID } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import type { AccessStore, OAuthClient } from '../../../../ports/access.js';
import { acceptableRedirect } from './redirects.js';
import { oauthError } from './reply.js';

const MAX_NAME = 64;
/** What the person will read: no control or direction-changing characters, and short. */
export function shownName(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim() : '';
  return [...text].slice(0, MAX_NAME).join('') || 'Unnamed client';
}
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');
const includes = (value: unknown, wanted: string): boolean =>
  value === undefined || (strings(value) && value.includes(wanted));

function redirectsOf(body: Record<string, unknown>): string[] | undefined {
  const uris = body.redirect_uris;
  if (!strings(uris) || uris.length < 1 || uris.length > 5) return undefined;
  return uris.every(acceptableRedirect) ? uris : undefined;
}
/** RFC 7591, for public clients that use the code flow and come back to this machine. Nothing else is stored. */
export async function register(store: AccessStore, input: unknown, reply: FastifyReply): Promise<FastifyReply> {
  const body = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const redirectUris = redirectsOf(body);
  if (!redirectUris)
    return oauthError(reply, 400, 'invalid_redirect_uri', 'One to five http loopback redirect addresses are accepted');
  const method = body.token_endpoint_auth_method ?? 'none';
  if (method !== 'none' || !includes(body.grant_types, 'authorization_code') || !includes(body.response_types, 'code'))
    return oauthError(reply, 400, 'invalid_client_metadata', 'Only public clients using the code flow are accepted');
  const client: OAuthClient = { id: randomUUID(), name: shownName(body.client_name), redirectUris };
  const stored = await store.registerClient(client, new Date().toISOString());
  if ('refused' in stored)
    return oauthError(reply, 503, 'temporarily_unavailable', 'No more clients can be registered');
  return reply
    .code(201)
    .header('Cache-Control', 'no-store')
    .send({
      client_id: client.id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: client.name,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
}
