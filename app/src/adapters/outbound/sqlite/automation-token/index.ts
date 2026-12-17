import type { SqlConnection } from '../connection.js';
import type {
  AutomationTokenOperation,
  AutomationTokenRecord,
  StoredAutomationToken,
} from '../../../../ports/automation-token.js';
import {
  captureAutomationTokenRecord,
  captureStoredAutomationToken,
} from '../../../../domain/automation-token/index.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { boundedCopy } from '../input-values.js';
import { StorageError } from '../protocol.js';
import { sqlIntegerColumn } from '../sql-columns.js';

/** Worker message and reply bound for a token operation. */
export const AUTOMATION_TOKEN_MESSAGE_BYTES = 1024;
const KINDS = ['loadAutomationToken', 'saveAutomationToken'];
/** Decision 059: the one automation token row (migration 053), written by compare-and-swap only. */
export function automationTokenOperation(input: unknown): input is AutomationTokenOperation {
  const descriptor = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'kind') : undefined;
  return !!descriptor && 'value' in descriptor && KINDS.includes(descriptor.value as string);
}
export function captureAutomationTokenOperation(input: unknown): AutomationTokenOperation {
  if (input && typeof input === 'object')
    requireRule(!Object.is(Object.getOwnPropertyDescriptor(input, 'expectedVersion')?.value, -0));
  const value = boundedCopy(input, AUTOMATION_TOKEN_MESSAGE_BYTES) as AutomationTokenOperation & { messageId?: number };
  requireRule(automationTokenOperation(value));
  requireClosedMessage(value);
  if (value.kind === 'loadAutomationToken') return { kind: value.kind };
  requireRule(
    Number.isSafeInteger(value.expectedVersion) &&
      value.expectedVersion >= 0 &&
      value.expectedVersion < Number.MAX_SAFE_INTEGER,
  );
  return { kind: value.kind, expectedVersion: value.expectedVersion, token: captureStoredAutomationToken(value.token) };
}
/** Exactly the operation's keys, plus an optional positive `messageId`. */
function requireClosedMessage(value: AutomationTokenOperation & { messageId?: number }): void {
  const keys = [
    'kind',
    ...(value.kind === 'saveAutomationToken' ? ['expectedVersion', 'token'] : []),
    ...(Object.hasOwn(value, 'messageId') ? ['messageId'] : []),
  ];
  requireRule(Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
  if (Object.hasOwn(value, 'messageId')) requireRule(Number.isSafeInteger(value.messageId) && value.messageId! > 0);
}
export function captureAutomationTokenReply(operation: AutomationTokenOperation, input: unknown) {
  const value = captureAutomationTokenRecord(input);
  if (operation.kind === 'saveAutomationToken')
    requireRule(value.version === operation.expectedVersion + 1 && same(value.token, operation.token));
  return value;
}
function same(left: StoredAutomationToken | null, right: StoredAutomationToken | null): boolean {
  return left?.tokenSha256 === right?.tokenSha256 && left?.createdAt === right?.createdAt;
}
export class AutomationTokens {
  constructor(private readonly db: SqlConnection) {}
  execute(operation: AutomationTokenOperation): AutomationTokenRecord {
    const current = this.load();
    if (operation.kind === 'loadAutomationToken') return current;
    // A replayed save whose write already committed answers its own result.
    if (current.version === operation.expectedVersion + 1 && same(current.token, operation.token)) return current;
    if (current.version !== operation.expectedVersion) throw new StorageError('conflict');
    const values = [operation.token?.tokenSha256 ?? null, operation.token?.createdAt ?? null];
    if (current.version === 0)
      this.db
        .prepare('INSERT INTO automation_token(id,version,token_sha256,created_at) VALUES(1,1,?,?)')
        .run(...values);
    else
      this.db
        .prepare('UPDATE automation_token SET version=version+1,token_sha256=?,created_at=? WHERE id=1')
        .run(...values);
    return this.load();
  }
  /** Any malformed row is `unavailable`. */
  private load(): AutomationTokenRecord {
    const row = this.db
      .prepare(`SELECT ${sqlIntegerColumn('version')},token_sha256,created_at FROM automation_token WHERE id=1`)
      .get();
    if (!row) return captureAutomationTokenRecord({ version: 0, token: null });
    try {
      const token = row.token_sha256 === null ? null : { tokenSha256: row.token_sha256, createdAt: row.created_at };
      return captureAutomationTokenRecord({ version: row.version, token });
    } catch {
      throw new StorageError('unavailable');
    }
  }
}
