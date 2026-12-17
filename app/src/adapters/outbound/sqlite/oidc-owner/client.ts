import type { OidcOwnerOperation, OidcOwnerRecord, OidcOwnerStore } from '../../../../ports/oidc-owner.js';

/** The metadata client's owner store: each call is one worker operation, its reply already checked. */
export function oidcOwnerClient(call: (operation: OidcOwnerOperation) => Promise<unknown>): OidcOwnerStore {
  return Object.freeze({
    load: () => call({ kind: 'loadOidcOwner' }) as Promise<OidcOwnerRecord>,
    save: (expectedVersion: number, owner: OidcOwnerRecord['owner'] & object) =>
      call({ kind: 'saveOidcOwner', expectedVersion, owner }) as Promise<OidcOwnerRecord>,
  });
}
