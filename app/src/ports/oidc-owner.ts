/** Private installation identity state (decision 058); never a public API resource or log value. */
import type { OidcOwner, OidcOwnerRecord } from '../domain/oidc-owner/index.js';
export type { OidcOwner, OidcOwnerRecord } from '../domain/oidc-owner/index.js';
export type OidcOwnerOperation =
  | { readonly kind: 'loadOidcOwner' }
  | { readonly kind: 'saveOidcOwner'; readonly expectedVersion: number; readonly owner: OidcOwner };
/** Compare-and-swap on one row: `save` succeeds only from `expectedVersion`, and returns the next. */
export interface OidcOwnerStore {
  load(): Promise<OidcOwnerRecord>;
  save(expectedVersion: number, owner: OidcOwner): Promise<OidcOwnerRecord>;
}
