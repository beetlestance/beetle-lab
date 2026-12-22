import { AsyncLocalStorage } from 'node:async_hooks';
import type { Principal } from '../../../../domain/access/index.js';

/** Who is making the current request, as far as attribution needs: ids only, names are read later. */
export interface Acting {
  readonly kind: 'user' | 'service_account';
  readonly id: string;
  readonly tokenId: string | null;
}

const scope = new AsyncLocalStorage<Acting | undefined>();

/** Runs a handler with its caller known to the metadata client. Loopback access has no named caller. */
export function actingAs<T>(principal: Principal | undefined, work: () => T): T {
  const acting =
    principal && principal.via !== 'local'
      ? { kind: principal.kind, id: principal.id, tokenId: principal.tokenId ?? null }
      : undefined;
  return scope.run(acting, work);
}

export function currentActing(): Acting | undefined {
  return scope.getStore();
}
