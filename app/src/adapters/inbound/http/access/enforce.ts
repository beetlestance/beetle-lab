import type { FastifyRequest } from 'fastify';
import {
  allows,
  bearerOnly,
  isAdmin,
  isOwner,
  roleIn,
  seesAnyWorkspace,
  seesOrganization,
} from '../../../../domain/access/index.js';
import type { Principal } from '../../../../domain/access/index.js';
import { ApiFault, PermissionRequired } from '../api-errors.js';
import { tokenAccess } from '@beetle/contracts/api';
import type { Need } from '@beetle/contracts/api';

const param = (request: FastifyRequest, name: string): string => {
  const value = (request.params as Record<string, unknown> | undefined)?.[name];
  if (typeof value !== 'string') throw new ApiFault('not_found');
  return value.toLowerCase();
};
function workspace(principal: Principal, id: string, need: 'read' | 'write'): void {
  const role = roleIn(principal, id);
  // No role at all hides the workspace; a role too small for the action is refused.
  if (role === undefined) throw new ApiFault('not_found');
  if (!allows(role, need)) throw new ApiFault('forbidden');
}
type Rule = (principal: Principal, request: FastifyRequest) => void;
const refuseUnless = (allowed: boolean, code: 'forbidden' | 'not_found' = 'forbidden'): void => {
  if (!allowed) throw new ApiFault(code);
};
const nothing: Rule = () => undefined;
const rules: Readonly<Record<Need, Rule>> = {
  public: nothing,
  exchange: nothing,
  session: nothing,
  any: nothing,
  filtered: nothing,
  seen: (principal) => refuseUnless(seesAnyWorkspace(principal)),
  owner: (principal) => refuseUnless(isOwner(principal)),
  admin: (principal, request) => {
    if (isAdmin(principal)) return;
    // What the caller cannot see at all stays hidden: only a visible workspace or organization is "forbidden".
    const params = (request.params ?? {}) as Record<string, unknown>;
    if (typeof params.workspaceId === 'string')
      refuseUnless(roleIn(principal, params.workspaceId.toLowerCase()) !== undefined, 'not_found');
    else if (typeof params.organizationId === 'string')
      refuseUnless(seesOrganization(principal, params.organizationId.toLowerCase()), 'not_found');
    refuseUnless(false);
  },
  org: (principal, request) => refuseUnless(seesOrganization(principal, param(request, 'organizationId')), 'not_found'),
  'ws:read': (principal, request) => workspace(principal, param(request, 'workspaceId'), 'read'),
  'ws:write': (principal, request) => workspace(principal, param(request, 'workspaceId'), 'write'),
  'ws:run': (principal, request) => workspace(principal, param(request, 'workspaceId'), 'write'),
  // Checked against the body's workspace in enforceBody, once the body is parsed.
  'folder:write': nothing,
};
/** Decision 081: the bearer's permissions are asked first, before any role is looked at. Missing means none. */
function admitBearer(principal: Principal, operation: string): void {
  const needed = tokenAccess(operation);
  if (needed === 'never') throw new ApiFault('forbidden');
  if (!principal.permissions?.includes(needed)) throw new PermissionRequired(needed);
}
/** Deny by default: the single place that turns a principal and a route into allow or refuse. */
export function enforce(principal: Principal, route: { name: string; need: Need }, request: FastifyRequest): void {
  if (bearerOnly(principal.via)) admitBearer(principal, route.name);
  const rule = Object.hasOwn(rules, route.need) ? rules[route.need] : undefined;
  if (!rule) throw new ApiFault('forbidden');
  rule(principal, request);
}
/** Whether this caller would pass `createRun`'s own gate here: what a preview says before a start is tried. */
export function startGate(principal: Principal | undefined, params: unknown): ApiFault | null {
  if (!principal) return null;
  try {
    enforce(principal, { name: 'createRun', need: 'ws:run' }, { params } as FastifyRequest);
    return null;
  } catch (error) {
    if (error instanceof ApiFault) return error;
    throw error;
  }
}
/**
 * A folder is addressed by id inside an organization and changed with its workspace scope in the body, which
 * only exists after parsing: this runs in `preHandler`. The store then refuses a folder outside that scope.
 */
export function enforceBody(principal: Principal, need: Need, request: FastifyRequest): void {
  if (need !== 'folder:write') return;
  const scope = (request.body as { scope?: { kind?: unknown; workspaceId?: unknown } } | undefined)?.scope;
  if (scope?.kind !== 'workspace' || typeof scope.workspaceId !== 'string') throw new ApiFault('malformed_request');
  workspace(principal, scope.workspaceId.toLowerCase(), 'write');
}
