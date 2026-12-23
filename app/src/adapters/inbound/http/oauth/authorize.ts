import type { FastifyReply } from 'fastify';
import type { AccessStore } from '../../../../ports/access.js';
import type { Clients } from './clients.js';
import { CONSENT_PATH } from './addresses.js';
import type { OAuthAddresses } from './addresses.js';
import type { Authorizations } from './pending.js';
import { matchRedirect } from './redirects.js';

/** Sends the browser to the client, with `iss` (RFC 9207). Only ever an address that matched the registration. */
export function clientAddressFor(
  addresses: OAuthAddresses,
  redirectUri: string,
  result: Readonly<Record<string, string>>,
  state: string | undefined,
): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(result)) url.searchParams.set(name, value);
  if (state !== undefined) url.searchParams.set('state', state);
  url.searchParams.set('iss', addresses.issuer);
  return url.href;
}
/** A request that cannot be trusted with a redirect stays on this site and says so. */
function stop(reply: FastifyReply, addresses: OAuthAddresses, reason: 'client' | 'redirect'): FastifyReply {
  return reply.redirect(`${addresses.site}${CONSENT_PATH}?problem=${reason}`, 303);
}
function sameResource(sent: string | undefined, resource: string): boolean {
  return sent !== undefined && URL.canParse(sent) && new URL(sent).href === new URL(resource).href;
}
function refusalOf(query: ReadonlyMap<string, string>, addresses: OAuthAddresses): string | undefined {
  if (query.get('response_type') !== 'code') return 'unsupported_response_type';
  const challenge = query.get('code_challenge') ?? '';
  if (query.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return 'invalid_request';
  if ((query.get('state') ?? '').length > 512) return 'invalid_request';
  return sameResource(query.get('resource'), addresses.resource) ? undefined : 'invalid_target';
}

export interface AuthorizeContext {
  readonly store: AccessStore;
  readonly clients: Clients;
  readonly addresses: OAuthAddresses;
  readonly waiting: Authorizations;
}
type Target = { readonly clientId: string; readonly redirectUri: string } | { readonly problem: 'client' | 'redirect' };
/** Who is asking, and whether the address they name to come back to is theirs: before this, no redirect. */
async function targetOf(clients: Clients, query: ReadonlyMap<string, string> | undefined): Promise<Target> {
  const clientId = query?.get('client_id') ?? '';
  const client = await clients.find(clientId);
  if (!client) return { problem: 'client' };
  const redirectUri = matchRedirect(client.redirectUris, query!.get('redirect_uri') ?? '');
  return redirectUri ? { clientId, redirectUri } : { problem: 'redirect' };
}
/**
 * Validates the request and hands it to the consent page under a new id. Nothing is approved here, whatever the
 * browser already has: a person always answers.
 */
export async function authorize(
  context: AuthorizeContext,
  query: ReadonlyMap<string, string> | undefined,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const { clients, addresses, waiting } = context;
  const target = await targetOf(clients, query);
  if ('problem' in target) return stop(reply, addresses, target.problem);
  const { clientId, redirectUri } = target;
  const state = query!.get('state');
  const back = (error: string) =>
    reply.redirect(clientAddressFor(addresses, redirectUri, { error }, state?.slice(0, 512)), 303);
  const error = refusalOf(query!, addresses);
  if (error) return back(error);
  const challenge = query!.get('code_challenge')!;
  const request = waiting.open({ clientId, redirectUri, state, challenge });
  if (!request) return back('invalid_request');
  return reply.redirect(`${addresses.site}${CONSENT_PATH}?request=${request}`, 303);
}
