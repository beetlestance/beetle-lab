import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { usablePermissions } from '@beetle/contracts/api';
import { holdsAnywhere, isAdmin, PLAIN_PERMISSIONS } from '../../../../domain/access/index.js';
import type { Principal, TokenPermission } from '../../../../domain/access/index.js';
import { ApiFault, InvalidFields } from '../api-errors.js';
import { registerApiOperation } from '../api-route.js';
import { clientAddressFor } from './authorize.js';
import type { OAuthAddresses } from './addresses.js';
import type { Clients } from './clients.js';
import type { Authorizations } from './pending.js';

const DEFAULT_DAYS = 90;

/** Only a signed-in person answers: never a token, a provider's service account or the archive's owner. */
function person(principal: Principal | undefined): Principal {
  if (!principal || principal.kind !== 'user') throw new ApiFault('forbidden');
  return principal;
}
/** What was ticked, refused if the person's role cannot use it now. */
function chosen(principal: Principal, asked: readonly TokenPermission[] | undefined): TokenPermission[] {
  const usable: readonly TokenPermission[] = usablePermissions({
    installation: isAdmin(principal),
    holds: (least) => holdsAnywhere(principal, least),
  });
  if (asked?.some((permission) => !usable.includes(permission)))
    throw new InvalidFields([{ path: '/permissions', code: 'range' }]);
  const wanted = asked ?? PLAIN_PERMISSIONS;
  return usable.filter((permission) => permission === 'read' || wanted.includes(permission));
}

/** The consent page's two operations. A session's writes carry the CSRF token, as every write of a browser does. */
export function registerConsentRoutes(
  server: FastifyInstance,
  options: {
    readonly authorize: onRequestAsyncHookHandler;
    readonly addresses: OAuthAddresses;
    readonly waiting: Authorizations;
    readonly clients: Clients;
  },
): void {
  const { addresses, waiting, clients } = options;
  server.register(async (scoped) => {
    scoped.addHook('onRequest', options.authorize);
    registerApiOperation(scoped, 'getOAuthRequest', async ({ principal, body }) => {
      person(principal);
      const request = waiting.read(body.request);
      const client = request && (await clients.find(request.clientId));
      if (!request || !client) throw new ApiFault('not_found');
      return { clientName: client.name, redirectHost: new URL(request.redirectUri).host };
    });
    registerApiOperation(scoped, 'decideOAuthRequest', async ({ principal, body }) => {
      const owner = person(principal);
      const permissions = body.approve ? chosen(owner, body.permissions) : [];
      const pending = waiting.read(body.request);
      const client = pending && (await clients.find(pending.clientId));
      // Taken after the last wait, so two answers cannot both get through.
      const request = client && waiting.take(body.request);
      if (!client || !request) throw new ApiFault('not_found');
      const back = (result: Record<string, string>) => ({
        redirectTo: clientAddressFor(addresses, request.redirectUri, result, request.state),
      });
      if (!body.approve) return back({ error: 'access_denied' });
      const code = waiting.issue({
        request,
        client,
        actor: { kind: owner.kind, id: owner.id, name: owner.name ?? owner.email, via: owner.via },
        userId: owner.id,
        permissions,
        expiresInDays: body.expiresInDays ?? DEFAULT_DAYS,
      });
      return code ? back({ code }) : back({ error: 'temporarily_unavailable' });
    });
  });
}
