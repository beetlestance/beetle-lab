import type {
  AutomationTokenOperation,
  AutomationTokenRecord,
  AutomationTokenStore,
} from '../../../../ports/automation-token.js';

/** The metadata client's token store: each call is one worker operation, its reply already checked. */
export function automationTokenClient(
  call: (operation: AutomationTokenOperation) => Promise<unknown>,
): AutomationTokenStore {
  return Object.freeze({
    load: () => call({ kind: 'loadAutomationToken' }) as Promise<AutomationTokenRecord>,
    save: (expectedVersion: number, token: AutomationTokenRecord['token']) =>
      call({ kind: 'saveAutomationToken', expectedVersion, token }) as Promise<AutomationTokenRecord>,
  });
}
