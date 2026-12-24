import type { Offer } from '@beetle/contracts';
import type { SealedSecret, SecretBinding } from './secrets.js';

export interface RunSecrets {
  readonly values: readonly { readonly name: string; readonly value: string }[];
  /** Names the agent can no longer be given: deleted, moved to another destination or unreadable. */
  readonly missing: readonly string[];
}
export interface SecretVault {
  status(): { available: boolean; problem: string | null };
  /** Null when this installation cannot encrypt. */
  seal(place: SecretBinding, value: string): Promise<SealedSecret | null>;
  forOffer(offer: Offer): Promise<RunSecrets>;
  /** Changes whenever one of the offer's stored secrets is replaced or deleted; null when it has none. No value. */
  mark(offer: Offer): Promise<string | null>;
}
