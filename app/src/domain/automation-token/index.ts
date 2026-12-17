import { encodeJson } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import { requireRule } from '../namespaces/index.js';

/**
 * Decision 059: the installation's one automation token. The token itself never persists: only
 * its SHA-256 digest, base64url (43 characters), and the time the owner created it.
 */
export interface StoredAutomationToken {
  readonly tokenSha256: string;
  readonly createdAt: string;
}
/** Version 0 has no row; a later version may hold no token once the owner deleted it. */
export interface AutomationTokenRecord {
  readonly version: number;
  readonly token: StoredAutomationToken | null;
}
export const AUTOMATION_TOKEN_RECORD_BYTES = 512;
function closed(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  requireRule(value !== null && typeof value === 'object' && !Array.isArray(value));
  requireRule(Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
}
export function captureStoredAutomationToken(input: unknown): StoredAutomationToken | null {
  const value: unknown = JSON.parse(encodeJson(input, AUTOMATION_TOKEN_RECORD_BYTES));
  if (value === null) return null;
  closed(value, ['tokenSha256', 'createdAt']);
  requireRule(typeof value.tokenSha256 === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value.tokenSha256));
  requireRule(validateApi('RunTimestamp', value.createdAt).ok);
  return Object.freeze(value as unknown as StoredAutomationToken);
}
export function captureAutomationTokenRecord(input: unknown): AutomationTokenRecord {
  if (input && typeof input === 'object')
    requireRule(!Object.is(Object.getOwnPropertyDescriptor(input, 'version')?.value, -0));
  const value: unknown = JSON.parse(encodeJson(input, AUTOMATION_TOKEN_RECORD_BYTES));
  closed(value, ['version', 'token']);
  requireRule(typeof value.version === 'number' && Number.isSafeInteger(value.version) && value.version >= 0);
  const token = captureStoredAutomationToken(value.token);
  requireRule(value.version !== 0 || token === null);
  return Object.freeze({ version: value.version, token });
}
