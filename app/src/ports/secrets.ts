import type { WorkspaceScope } from '@beetle/contracts/api';
import type { StoredSecretRef } from '../domain/environments/index.js';

export type SecretLevel = StoredSecretRef['level'];
export type SecretScope = { readonly kind: 'organization'; readonly organizationId: string } | WorkspaceScope;
/** A value as the database holds it: AES-256-GCM, the tag after the ciphertext, all base64. */
export interface SealedSecret {
  readonly keyId: string;
  readonly nonce: string;
  readonly data: string;
}
/** Where a secret lives. A sealed value is bound to all of this, so a row cannot be moved. */
export interface SecretBinding {
  readonly organizationId: string;
  readonly environmentId: string;
  readonly level: SecretLevel;
  /** Empty for the organisation, the workspace id, or the person. */
  readonly owner: string;
  readonly name: string;
  readonly destination: string;
}
export interface SecretChange {
  readonly scope: SecretScope;
  readonly level: SecretLevel;
  readonly name: string;
  readonly destination: string;
  readonly expectedVersion: number;
}
/** What anyone is told about a secret. There is no value to tell. */
export interface SecretSummary {
  readonly name: string;
  readonly level: SecretLevel;
  readonly destination: string;
  readonly version: number;
  /** False when this installation's key cannot read it. */
  readonly readable: boolean;
  readonly updatedAt: string;
  readonly updatedBy: string | null;
}
export interface SealedSecretRow extends SealedSecret, SecretBinding {
  readonly id: string;
}
export interface SecretStore {
  list(scope: SecretScope, id: string): Promise<SecretSummary[]>;
  set(
    id: string,
    change: SecretChange & { sealed: SealedSecret; singleLine: boolean; newId: string },
  ): Promise<SecretSummary>;
  remove(id: string, change: SecretChange): Promise<SecretSummary>;
  sealed(organizationId: string, ids: readonly string[]): Promise<SealedSecretRow[]>;
  useKey(keyId: string | null): Promise<null>;
  count(): Promise<number>;
}
