import type { FastifyRequest } from 'fastify';
import {
  allows,
  bearerOnly,
  holdsAnywhere,
  isAdmin,
  isOwner,
  organizationRole,
  roleIn,
  seesOrganization,
} from '../../../../domain/access/index.js';
import type { Principal, WorkspaceNeed } from '../../../../domain/access/index.js';
import { ApiFault, PermissionRequired } from '../api-errors.js';
import { tokenAccess } from '@beetle/contracts/api';
import type { Need } from '@beetle/contracts/api';

const param = (request: FastifyRequest, name: string): string => {
  const value = (request.params as Record<string, unknown> | undefined)?.[name];
  if (typeof value !== 'string') throw new ApiFault('not_found');
  return value.toLowerCase();
};
function workspace(principal: Principal, id: string, need: WorkspaceNeed): void {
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
  seen: (principal) => refuseUnless(holdsAnywhere(principal, 'viewer')),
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
  'ws:run': (principal, request) => workspace(principal, param(request, 'workspaceId'), 'run'),
  'ws:admin': (principal, request) => workspace(principal, param(request, 'workspaceId'), 'admin'),
  'org:admin': (principal, request) => {
    const id = param(request, 'organizationId');
    refuseUnless(seesOrganization(principal, id), 'not_found');
    refuseUnless(organizationRole(principal, id) === 'admin');
  },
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
/** Decision 100: how much of the shared machines an organisation may use is not its own Admin's to change. */
function enforceCapacity(principal: Principal, body: unknown): void {
  const patch = (body as { patch?: unknown } | undefined)?.patch;
  if (patch !== null && typeof patch === 'object' && 'capacity' in patch) refuseUnless(isAdmin(principal));
}
/**
 * Decision 100: an address is unique in the installation, so trying one tells whether another organisation has it. The
 * organisation's own Admin changes its name only.
 */
function enforceSlug(principal: Principal, body: unknown): void {
  if (body !== null && typeof body === 'object' && 'slug' in body) refuseUnless(isAdmin(principal));
}
/** Decision 101: how long the audit list is kept is a person's to change, in the browser. */
function enforceAuditRetention(principal: Principal, body: unknown): void {
  const patch = (body as { patch?: unknown } | undefined)?.patch;
  if (patch !== null && typeof patch === 'object' && 'auditRetentionDays' in patch)
    refuseUnless(!bearerOnly(principal.via));
}
/**
 * What only the parsed body can say, so this runs in `preHandler`: the capacity part of an organisation's settings,
 * its address, the audit part of the installation's settings, and the workspace of a folder, which is addressed by id
 * inside an organization. The store then refuses a folder outside that scope.
 */
export function enforceBody(principal: Principal, route: { name: string; need: Need }, request: FastifyRequest): void {
  if (route.name === 'patchOrganizationSettings') return enforceCapacity(principal, request.body);
  if (route.name === 'patchOrganization') return enforceSlug(principal, request.body);
  if (route.name === 'patchInstallationSettings') return enforceAuditRetention(principal, request.body);
  if (route.need !== 'folder:write') return;
  const scope = (request.body as { scope?: { kind?: unknown; workspaceId?: unknown } } | undefined)?.scope;
  if (scope?.kind !== 'workspace' || typeof scope.workspaceId !== 'string') throw new ApiFault('malformed_request');
  workspace(principal, scope.workspaceId.toLowerCase(), 'write');
}
