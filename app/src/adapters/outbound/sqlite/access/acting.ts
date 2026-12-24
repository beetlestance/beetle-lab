import { AsyncLocalStorage } from 'node:async_hooks';
import type { AccessVia, Principal } from '../../../../domain/access/index.js';

/** Who is making the current request, as far as attribution needs: ids only, names are read later. */
export interface Acting {
  readonly kind: 'user' | 'service_account';
  readonly id: string;
  readonly tokenId: string | null;
  readonly via: Exclude<AccessVia, 'local'>;
}
/** The loopback profile has no named caller, only the fact that it is the person at this machine. */
export type Caller = Acting | { readonly via: 'local' };

const scope = new AsyncLocalStorage<Caller | undefined>();

/** Set for all the work of one API request, also before its caller is known. */
const requests = new AsyncLocalStorage<true>();
export function asRequest(work: () => void): void {
  requests.run(true, work);
}
/** Whether an API request is asking, rather than one of the backend's own loops. */
export function inRequest(): boolean {
  return requests.getStore() === true || scope.getStore() !== undefined;
}

/** Runs a handler with its caller known to the metadata client. Loopback access has no named caller. */
export function actingAs<T>(principal: Principal | undefined, work: () => T): T {
  const caller = !principal
    ? undefined
    : principal.via === 'local'
      ? { via: principal.via }
      : { kind: principal.kind, id: principal.id, tokenId: principal.tokenId ?? null, via: principal.via };
  return scope.run(caller, work);
}

export function currentActing(): Caller | undefined {
  return scope.getStore();
}
