import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Principal } from '../../../../domain/access/index.js';
import type { AccessStore, Actor } from '../../../../ports/access.js';
import { logRepeated } from '../../../../application/backoff/index.js';
import { auditDetailOf, principalOf } from './context.js';
import { enforceBody } from './enforce.js';
import { AUDITED_SESSION, routeNeed, SELF_AUDITED } from '@beetle/contracts/api';

/** Routes outside the catalogue that run before sign-in: the provider redirects. */
const NAVIGATION = new Set(['GET /api/v2/auth/oidc/start', 'GET /api/v2/auth/oidc/callback']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const methods = (method: string | readonly string[]): string[] => (typeof method === 'string' ? [method] : [...method]);

function createdId(payload: unknown): string | null {
  if (typeof payload !== 'string' || payload.length > 65536) return null;
  try {
    const reply = JSON.parse(payload) as { id?: unknown; agent?: { id?: unknown } };
    // A new agent's id is nested beside its join token.
    const id = reply.id ?? reply.agent?.id;
    return typeof id === 'string' && UUID.test(id) ? id : null;
  } catch {
    return null;
  }
}
function target(params: Record<string, unknown> | undefined): string | null {
  const ids = Object.values(params ?? {}).filter(
    (value): value is string => typeof value === 'string' && UUID.test(value),
  );
  return ids.at(-1)?.toLowerCase() ?? null;
}
/**
 * Decision 077: hooks every route gets.
 * - Startup refuses a route under /api/v2 that has no permission (deny by default, checked again per request).
 * - `preHandler` runs the one permission that needs the parsed body (a folder's workspace).
 * - `onSend` records the acting principal of every successful change not already audited by the store.
 */
export function registerAccessHooks(server: FastifyInstance, store: AccessStore | undefined): void {
  server.addHook('onRoute', (route) => {
    if (!route.url.startsWith('/api/v2/')) return;
    for (const method of methods(route.method)) {
      if (!NAVIGATION.has(`${method === 'HEAD' ? 'GET' : method} ${route.url}`) && !routeNeed(method, route.url))
        throw new Error(`Route without a permission: ${method} ${route.url}`);
    }
  });
  server.addHook('preHandler', async (request) => {
    const principal = principalOf(request);
    const route = routeNeed(request.method, request.routeOptions.url);
    if (principal && route) enforceBody(principal, route.need, request);
  });
  if (store) server.addHook('onSend', recordChange(store));
}
/** Whether a finished request is a successful change by a known caller that the store does not audit itself. */
function auditable(request: FastifyRequest, reply: FastifyReply): { principal: Principal; name: string } | undefined {
  const principal = principalOf(request);
  const route = routeNeed(request.method, request.routeOptions.url);
  const change = request.method !== 'GET' && request.method !== 'HEAD';
  if (!change || !principal || !route || reply.statusCode >= 300 || SELF_AUDITED.has(route.name)) return undefined;
  const silent = route.need === 'exchange' || (route.need === 'session' && !AUDITED_SESSION.has(route.name));
  return silent ? undefined : { principal, name: route.name };
}
function workspaceOf(params: Record<string, unknown> | undefined): string | null {
  const id = typeof params?.workspaceId === 'string' ? params.workspaceId.toLowerCase() : '';
  return UUID.test(id) ? id : null;
}
/** The server has no request logger, so this writes the line itself: the operation and a closed code only. */
function logUnwritten(operation: string, error: unknown, requestId: string): void {
  const own: unknown = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  const code = typeof own === 'string' && /^[a-z_]{1,64}$/.test(own) ? own : 'unknown';
  const line = { component: 'backend', event: 'audit_write_failed', operation, code, requestId };
  logRepeated(JSON.stringify([line.event, operation, code]), line);
}
function recordChange(store: AccessStore) {
  return async (request: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<unknown> => {
    const found = auditable(request, reply);
    if (!found) return payload;
    const { principal } = found;
    const params = request.params as Record<string, unknown> | undefined;
    const actor: Actor = {
      kind: principal.kind,
      id: principal.id,
      name: principal.name ?? principal.email,
      via: principal.via,
      ...(principal.tokenId === undefined ? {} : { tokenId: principal.tokenId }),
    };
    try {
      await store.recordAudit(
        actor,
        {
          action: found.name,
          targetKind: null,
          targetId: createdId(payload) ?? target(params),
          workspaceId: workspaceOf(params),
          detail: auditDetailOf(request) ?? null,
        },
        new Date().toISOString(),
      );
    } catch (error) {
      // Fail closed: the caller must not take an unaudited change for a normal success. The change itself is already
      // committed (the store has no shared transaction with the route), so the answer says the record is missing.
      const requestId = randomUUID();
      logUnwritten(found.name, error, requestId);
      reply.code(503);
      return JSON.stringify({
        code: 'storage_unavailable',
        message: 'The change was applied but its audit record could not be written; check before retrying',
        retryable: false,
        requestId,
        fields: [],
      });
    }
    return payload;
  };
}
