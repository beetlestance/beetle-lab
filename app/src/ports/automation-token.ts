/** Private installation credential state (decision 059); never a public API resource or log value. */
import type { AutomationTokenRecord, StoredAutomationToken } from '../domain/automation-token/index.js';
export type { AutomationTokenRecord, StoredAutomationToken } from '../domain/automation-token/index.js';
export type AutomationTokenOperation =
  | { readonly kind: 'loadAutomationToken' }
  | {
      readonly kind: 'saveAutomationToken';
      readonly expectedVersion: number;
      readonly token: StoredAutomationToken | null;
    };
/** Compare-and-swap on one row: `save` succeeds only from `expectedVersion`, and returns the next. */
export interface AutomationTokenStore {
  load(): Promise<AutomationTokenRecord>;
  save(expectedVersion: number, token: StoredAutomationToken | null): Promise<AutomationTokenRecord>;
}
