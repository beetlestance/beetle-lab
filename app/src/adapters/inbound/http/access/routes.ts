import { randomUUID } from 'node:crypto';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { TOKEN_PERMISSIONS } from '@beetle/contracts/api';
import type { AccessMe, AccessToken, AuditEntry } from '@beetle/contracts/api';
import { isAdmin, PLAIN_PERMISSIONS } from '../../../../domain/access/index.js';
import type { Principal, PrincipalKind, TokenPermission } from '../../../../domain/access/index.js';
import type { AccessStore, Actor, MemberChange, MemberRow, Refused, TokenRow } from '../../../../ports/access.js';
import { ApiFault, InvalidFields } from '../api-errors.js';
import { registerApiOperation } from '../api-route.js';
import { newToken, TOKEN_PREFIX, tokenDigest } from './bearer.js';

export const DEFAULT_TOKEN_DAYS = 90;
const DAY_MS = 86_400_000;

function caller(principal: Principal | undefined): Principal {
  if (!principal) throw new ApiFault('forbidden');
  return principal;
}
const actorOf = (principal: Principal | undefined): Actor => {
  const p = caller(principal);
  return { kind: p.kind, id: p.id, name: p.name ?? p.email, via: p.via };
};
/** A store refusal is one of four fixed answers; nothing else leaves the store. */
function accepted<T extends object>(result: T | Refused): T {
  if ('refused' in result) {
    const code = {
      not_found: 'not_found',
      forbidden: 'forbidden',
      conflict: 'conflict',
      invalid: 'invalid_value',
    } as const;
    throw new ApiFault(code[(result as Refused).refused]);
  }
  return result;
}
const defined = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
const now = (): string => new Date().toISOString();

function me(principal: Principal): AccessMe {
  return {
    kind: principal.kind,
    id: principal.id,
    name: principal.name,
    email: principal.email,
    installationRole: principal.installationRole,
    via: principal.via,
    ...(principal.via === 'token' || principal.via === 'idp_token'
      ? { tokenPermissions: [...(principal.permissions ?? [])], tokenCanManage: canManage(principal.permissions ?? []) }
      : {}),
    organizations: principal.organizations.map((grant) => ({ ...grant })),
    grants: principal.grants.map((grant) => ({ ...grant })),
  };
}
const canManage = (permissions: readonly TokenPermission[]): boolean =>
  permissions.some((permission) => !PLAIN_PERMISSIONS.includes(permission));
const tokenView = ({ connection, ...row }: TokenRow): AccessToken => ({
  ...row,
  kind: connection ? 'connection' : 'token',
  permissions: [...row.permissions],
  canManage: canManage(row.permissions),
});
/** What a new token gets. `canManage` is the request of a client from before permissions could be named. */
function requested(body: { permissions?: readonly TokenPermission[]; canManage?: boolean }): TokenPermission[] {
  if (body.permissions && body.canManage !== undefined)
    throw new InvalidFields([{ path: '/canManage', code: 'conflict' }]);
  const asked = body.permissions ?? [...PLAIN_PERMISSIONS, ...(body.canManage ? (['edit', 'settings'] as const) : [])];
  return TOKEN_PERMISSIONS.filter((permission) => permission === 'read' || asked.includes(permission));
}
const encodeSeq = (seq: number): string => Buffer.from(String(seq)).toString('base64url');
function decodeSeq(cursor: string | undefined): number | null {
  if (cursor === undefined) return null;
  const text = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!/^[1-9][0-9]{0,15}$/.test(text)) throw new ApiFault('cursor_expired');
  return Number(text);
}

function registerPeople(server: FastifyInstance, store: AccessStore): void {
  registerApiOperation(server, 'getAccessMe', async ({ principal }) => me(caller(principal)));
  registerApiOperation(server, 'listAccessUsers', async () => store.listUsers());
  registerApiOperation(server, 'patchAccessUser', async ({ principal, params, body }) =>
    accepted(
      await store.patchUser(
        actorOf(principal),
        params.userId,
        defined({ role: body.installationRole, disabled: body.disabled }) as {
          role?: 'admin' | 'none';
          disabled?: boolean;
        },
        now(),
      ),
    ),
  );
  registerApiOperation(server, 'transferOwnership', async ({ principal, body }) =>
    accepted(await store.transferOwnership(actorOf(principal), body.userId, now())),
  );
}
interface ChangeBody {
  readonly role?: MemberChange['role'] | undefined;
  readonly workspaces?: MemberChange['workspaces'] | undefined;
}
const changeOf = ({ role, workspaces }: ChangeBody): MemberChange => ({
  ...(role === undefined ? {} : { role }),
  ...(workspaces === undefined
    ? {}
    : { workspaces: workspaces.map((entry) => ({ ...entry, workspaceId: entry.workspaceId.toLowerCase() })) }),
});
const memberOf = (params: { organizationId: string; principalKind: PrincipalKind; principalId: string }) => ({
  kind: params.principalKind,
  principalId: params.principalId.toLowerCase(),
  organizationId: params.organizationId.toLowerCase(),
});
const memberView = (row: MemberRow) => ({ ...row, workspaces: row.workspaces.map((entry) => ({ ...entry })) });
/** Decision 100: the store asks again whose Admin is calling and whom it may change. */
function registerMembers(server: FastifyInstance, store: AccessStore): void {
  registerApiOperation(server, 'listOrganizationMembers', async ({ params }) => {
    const { items, truncated } = await store.listMembers(params.organizationId.toLowerCase());
    return { items: items.map(memberView), truncated };
  });
  registerApiOperation(server, 'addOrganizationMember', async ({ principal, params, body }) => {
    const organizationId = params.organizationId.toLowerCase();
    const email = body.email.trim();
    return memberView(
      accepted(await store.addMember(actorOf(principal), organizationId, email, changeOf(body), now())),
    );
  });
  registerApiOperation(server, 'patchOrganizationMember', async ({ principal, params, body }) =>
    memberView(accepted(await store.changeMember(actorOf(principal), memberOf(params), changeOf(body), now()))),
  );
  registerApiOperation(server, 'deleteOrganizationMember', async ({ principal, params }) =>
    accepted(await store.removeMember(actorOf(principal), memberOf(params), now())),
  );
}
function registerMachines(server: FastifyInstance, store: AccessStore): void {
  registerApiOperation(server, 'listServiceAccounts', async () => store.listServiceAccounts());
  registerApiOperation(server, 'createServiceAccount', async ({ principal, body }) =>
    accepted(await store.createServiceAccount(actorOf(principal), defined(body), randomUUID(), now())),
  );
  registerApiOperation(server, 'patchServiceAccount', async ({ principal, params, body }) =>
    accepted(await store.patchServiceAccount(actorOf(principal), params.serviceAccountId, defined(body), now())),
  );
  registerApiOperation(server, 'deleteServiceAccount', async ({ principal, params }) =>
    accepted(await store.deleteServiceAccount(actorOf(principal), params.serviceAccountId, now())),
  );
  registerApiOperation(server, 'listSeenMachineIdentities', async () => ({ items: await store.listSeenMachines() }));
  registerApiOperation(server, 'listWorkspaceAccess', async ({ params }) => ({
    items: await store.listWorkspaceAccess(params.workspaceId.toLowerCase()),
  }));
  registerApiOperation(server, 'putWorkspaceAccess', async ({ principal, params, body }) =>
    accepted(
      await store.putGrant(
        actorOf(principal),
        {
          kind: params.principalKind,
          principalId: params.principalId.toLowerCase(),
          workspaceId: params.workspaceId.toLowerCase(),
          role: body.role,
        },
        now(),
      ),
    ),
  );
  registerApiOperation(server, 'deleteWorkspaceAccess', async ({ principal, params }) =>
    accepted(
      await store.deleteGrant(
        actorOf(principal),
        {
          kind: params.principalKind,
          principalId: params.principalId.toLowerCase(),
          workspaceId: params.workspaceId.toLowerCase(),
        },
        now(),
      ),
    ),
  );
}
function registerTokens(server: FastifyInstance, store: AccessStore): void {
  registerApiOperation(server, 'listMyTokens', async ({ principal }) => ({
    items: (await store.listTokens(caller(principal).id)).map(tokenView),
  }));
  registerApiOperation(server, 'listAllTokens', async () => ({ items: (await store.listTokens(null)).map(tokenView) }));
  registerApiOperation(server, 'createAccessToken', async ({ principal, body }) => {
    const owner = caller(principal);
    // Only a signed-in user mints a token for itself: never a service account, never for someone else.
    if (owner.kind !== 'user') throw new ApiFault('forbidden');
    const token = newToken();
    const created = Date.now();
    const expiresAt = new Date(created + (body.expiresInDays ?? DEFAULT_TOKEN_DAYS) * DAY_MS).toISOString();
    const record = accepted(
      await store.createToken(
        actorOf(principal),
        {
          id: randomUUID(),
          userId: owner.id,
          name: body.name,
          prefix: token.slice(0, TOKEN_PREFIX.length + 4),
          digest: tokenDigest(token),
          expiresAt,
          permissions: requested(body),
        },
        new Date(created).toISOString(),
      ),
    );
    return { token, record: tokenView(record) };
  });
  registerApiOperation(server, 'revokeAccessToken', async ({ principal, params }) =>
    accepted(
      await store.revokeToken(
        actorOf(principal),
        params.tokenId,
        isAdmin(caller(principal)) ? null : caller(principal).id,
        now(),
      ),
    ),
  );
  registerApiOperation(server, 'listAuditLog', async ({ query }) => {
    const rows = await store.listAudit(decodeSeq(query.cursor), query.limit + 1, {
      actorId: query.actorId?.toLowerCase() ?? null,
      action: query.action ?? null,
      workspaceId: query.workspaceId?.toLowerCase() ?? null,
    });
    const items: AuditEntry[] = rows.slice(0, query.limit).map((row) => ({ ...row }));
    const last = items.at(-1);
    return { items, nextCursor: rows.length > query.limit && last ? encodeSeq(last.seq) : null };
  });
}

/** Decision 077: the access operations. The guard has already checked each one's permission; the store checks again. */
export function registerAccessRoutes(
  server: FastifyInstance,
  authorize: onRequestAsyncHookHandler,
  store: AccessStore,
): void {
  server.register(async (scoped) => {
    scoped.addHook('onRequest', authorize);
    registerPeople(scoped, store);
    registerMembers(scoped, store);
    registerMachines(scoped, store);
    registerTokens(scoped, store);
  });
}
