import { randomUUID } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import type { AccessStore } from '../../../../ports/access.js';
import type { OAuthAddresses } from './addresses.js';
import { storageId, wellFormed } from './clients.js';
import type { gate } from './gate.js';
import type { Approval, Authorizations } from './pending.js';
import type { Rotated, Rotations } from './rotations.js';
import { oauthError } from './reply.js';
import { digestOf, newAccessToken, provesChallenge, refreshFamily, refreshToken, secret } from './secrets.js';

/** How long an access token is good for; the connection itself has the expiry the person chose. */
const ACCESS_SECONDS = 3600;
const DAY_MS = 86_400_000;
const iso = (ms: number): string => new Date(ms).toISOString();

export interface TokenContext {
  readonly store: AccessStore;
  readonly addresses: OAuthAddresses;
  readonly waiting: Authorizations;
  readonly rotations: Rotations;
  readonly queued: ReturnType<typeof gate>;
}
type Form = ReadonlyMap<string, string>;
const refused = (reply: FastifyReply) =>
  oauthError(reply, 400, 'invalid_grant', 'The code or refresh token is not valid; sign in again');

function issued(reply: FastifyReply, access: string, refresh: string, seconds: number): FastifyReply {
  return reply
    .code(200)
    .header('Cache-Control', 'no-store')
    .header('Pragma', 'no-cache')
    .send({ access_token: access, token_type: 'Bearer', expires_in: seconds, refresh_token: refresh });
}
const seconds = (now: number, expiresAt: number): number =>
  Math.max(1, Math.min(ACCESS_SECONDS, Math.floor((expiresAt - now) / 1000)));

/** The code must come back from the same client, for the same address, with the verifier of its challenge. */
function proven(approval: Approval, form: Form): boolean {
  const { request } = approval;
  return (
    form.get('client_id') === request.clientId &&
    form.get('redirect_uri') === request.redirectUri &&
    provesChallenge(form.get('code_verifier') ?? '', request.challenge)
  );
}
async function exchange(context: TokenContext, form: Form, reply: FastifyReply): Promise<FastifyReply> {
  const id = randomUUID();
  const found = context.waiting.redeem(form.get('code') ?? '', id);
  if (!found) return refused(reply);
  const now = Date.now();
  if ('replayed' in found) {
    const { actor, userId } = found.replayed;
    await context.store.revokeToken(actor, found.connectionId, userId, iso(now));
    return refused(reply);
  }
  const { approval } = found;
  if (!proven(approval, form)) return refused(reply);
  const family = secret();
  const access = newAccessToken();
  const refresh = refreshToken(family);
  const expiresAt = now + approval.expiresInDays * DAY_MS;
  const life = seconds(now, expiresAt);
  const stored = await context.store.createConnection(
    approval.actor,
    {
      id,
      userId: approval.userId,
      client: approval.client,
      name: approval.client.name,
      permissions: approval.permissions,
      familyDigest: digestOf(family),
      accessDigest: digestOf(access),
      accessExpiresAt: iso(now + life * 1000),
      refreshDigest: digestOf(refresh),
      expiresAt: iso(expiresAt),
    },
    iso(now),
  );
  return 'refused' in stored ? refused(reply) : issued(reply, access, refresh, life);
}
/** Exchanges the presented token for `next`; undefined when the store refuses it. */
async function rotate(
  context: TokenContext,
  clientId: string,
  familyDigest: string,
  presented: string,
  next: { access: string; refresh: string; accessExpiresAt: string },
): Promise<Rotated | undefined> {
  const exchanged = {
    clientId: storageId(clientId),
    familyDigest,
    refreshDigest: digestOf(presented),
    next: {
      accessDigest: digestOf(next.access),
      accessExpiresAt: next.accessExpiresAt,
      refreshDigest: digestOf(next.refresh),
    },
  };
  const stored = await context.queued(() => context.store.refreshConnection(exchanged, iso(Date.now())));
  return 'refused' in stored ? undefined : { ...next, expiresAt: stored.expiresAt };
}
async function renew(context: TokenContext, form: Form, reply: FastifyReply): Promise<FastifyReply> {
  const presented = form.get('refresh_token') ?? '';
  const family = refreshFamily(presented);
  const clientId = form.get('client_id')!;
  if (!family || !wellFormed(clientId)) return refused(reply);
  const familyDigest = digestOf(family);
  const digest = digestOf(presented);
  const earlier = context.rotations.find(digest, clientId);
  let rotated: Rotated | undefined;
  if (earlier) {
    const first = await earlier;
    // Writes the same pair over itself: refused if the connection has since been revoked or has moved on.
    rotated = first && (await rotate(context, clientId, familyDigest, first.refresh, first));
  } else {
    const next = {
      access: newAccessToken(),
      refresh: refreshToken(family),
      accessExpiresAt: iso(Date.now() + ACCESS_SECONDS * 1000),
    };
    rotated = await context.rotations.run(digest, clientId, () =>
      rotate(context, clientId, familyDigest, presented, next),
    );
  }
  if (!rotated) return refused(reply);
  const until = Math.min(Date.parse(rotated.accessExpiresAt), Date.parse(rotated.expiresAt));
  return issued(reply, rotated.access, rotated.refresh, seconds(Date.now(), until));
}
export async function token(context: TokenContext, form: Form | undefined, reply: FastifyReply): Promise<FastifyReply> {
  if (!form || !form.get('client_id'))
    return oauthError(reply, 400, 'invalid_request', 'A form with client_id, each parameter once, is expected');
  const resource = form.get('resource');
  if (
    resource !== undefined &&
    resource !== context.addresses.resource &&
    resource !== `${context.addresses.resource}/`
  )
    return oauthError(reply, 400, 'invalid_target', 'Tokens are issued for this installation’s MCP address only');
  const grant = form.get('grant_type');
  if (grant === 'authorization_code') return exchange(context, form, reply);
  if (grant === 'refresh_token') return renew(context, form, reply);
  return oauthError(reply, 400, 'unsupported_grant_type', 'authorization_code and refresh_token are supported');
}
