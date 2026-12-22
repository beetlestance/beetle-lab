import type { FastifyRequest } from 'fastify';
import type { BrowserSession } from '@beetle/contracts/api';
import type { Principal } from '../../../../domain/access/index.js';

/** The caller the guard resolved for this request; set once by the guard, read by handlers and the audit hook. */
const principals = new WeakMap<FastifyRequest, Principal>();
export function setPrincipal(request: FastifyRequest, principal: Principal): void {
  principals.set(request, principal);
}
export function principalOf(request: FastifyRequest): Principal | undefined {
  return principals.get(request);
}

const views = new WeakMap<FastifyRequest, BrowserSession>();
/** The session view the guard authenticated, so the session route need not read the store twice. */
export function setSessionView(request: FastifyRequest, view: BrowserSession): void {
  views.set(request, view);
}
export function sessionViewOf(request: FastifyRequest): BrowserSession | undefined {
  return views.get(request);
}

/** Requests the run event stream re-authorizes on its own timer: the guard never counts them against a failure limit. */
const rechecks = new WeakSet<FastifyRequest>();
export function markRecheck(request: FastifyRequest): void {
  rechecks.add(request);
}
export function isRecheck(request: FastifyRequest): boolean {
  return rechecks.has(request);
}
