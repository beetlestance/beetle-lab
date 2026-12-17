import { encodeCanonicalJson } from '@beetle/contracts';
import type { SqlConnection } from '../connection.js';
import type { LocalSessionOperation, LocalSessionRecord } from '../../../../ports/local-session.js';
import type { OidcOwnerOperation, OidcOwnerRecord } from '../../../../ports/oidc-owner.js';
import type { AutomationTokenOperation, AutomationTokenRecord } from '../../../../ports/automation-token.js';
import { captureSessionRecord, captureStoredSession } from '../../../../domain/local-session/index.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { boundedCopy } from '../input-values.js';
import { StorageError } from '../protocol.js';
import { transaction } from '../transaction.js';
import { storedJson } from '../stored-values.js';
import { sqlIntegerColumn } from '../sql-columns.js';
import {
  OIDC_OWNER_MESSAGE_BYTES,
  captureOidcOwnerOperation,
  captureOidcOwnerReply,
  oidcOwnerOperation,
  OidcOwners,
} from '../oidc-owner/index.js';
import {
  AUTOMATION_TOKEN_MESSAGE_BYTES,
  automationTokenOperation,
  AutomationTokens,
  captureAutomationTokenOperation,
  captureAutomationTokenReply,
} from '../automation-token/index.js';
/** Saved sessions are canonical JSON of at most 1024 bytes. */
const SESSION_JSON_BYTES = 1024;
/**
 * The installation's private credential rows: the browser session, the OIDC owner (decision 058)
 * and the automation token (decision 059).
 */
export type CredentialOperation = LocalSessionOperation | OidcOwnerOperation | AutomationTokenOperation;
type CredentialRecord = LocalSessionRecord | OidcOwnerRecord | AutomationTokenRecord;
export function localSessionOperation(input: unknown): input is CredentialOperation {
  return sessionOperation(input) || oidcOwnerOperation(input) || automationTokenOperation(input);
}
/** The metadata worker's credential operation kinds: the session row, the OIDC owner and the token. */
export const CREDENTIAL_KINDS: readonly string[] = [
  'loadLocalSession',
  'saveLocalSession',
  'loadOidcOwner',
  'saveOidcOwner',
  'loadAutomationToken',
  'saveAutomationToken',
];
/** The worker reply bound of one credential operation. */
export function credentialReplyLimit(operation: CredentialOperation): number {
  if (oidcOwnerOperation(operation)) return OIDC_OWNER_MESSAGE_BYTES;
  return automationTokenOperation(operation) ? AUTOMATION_TOKEN_MESSAGE_BYTES : 2048;
}
function sessionOperation(input: unknown): input is LocalSessionOperation {
  const descriptor = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'kind') : undefined;
  return (
    !!descriptor &&
    'value' in descriptor &&
    ['loadLocalSession', 'saveLocalSession'].includes(descriptor.value as string)
  );
}
export function captureLocalSessionOperation(input: unknown): CredentialOperation {
  if (automationTokenOperation(input)) return captureAutomationTokenOperation(input);
  return oidcOwnerOperation(input) ? captureOidcOwnerOperation(input) : captureSessionOperation(input);
}
function captureSessionOperation(input: unknown): LocalSessionOperation {
  rejectRawNegativeVersion(input);
  const value = boundedCopy(input, 2048) as LocalSessionOperation & { messageId?: number };
  requireRule(sessionOperation(value));
  const keys = [
    'kind',
    ...(value.kind === 'saveLocalSession' ? ['expectedVersion', 'session'] : []),
    ...(Object.hasOwn(value, 'messageId') ? ['messageId'] : []),
  ];
  requireRule(Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
  if (Object.hasOwn(value, 'messageId')) requireRule(Number.isSafeInteger(value.messageId) && value.messageId! > 0);
  if (value.kind === 'loadLocalSession') return { kind: value.kind };
  requireRule(
    Number.isSafeInteger(value.expectedVersion) &&
      value.expectedVersion >= 0 &&
      value.expectedVersion < Number.MAX_SAFE_INTEGER &&
      !Object.is(value.expectedVersion, -0),
  );
  return { kind: value.kind, expectedVersion: value.expectedVersion, session: captureStoredSession(value.session) };
}
export function captureLocalSessionReply(operation: LocalSessionOperation, input: unknown): LocalSessionRecord;
export function captureLocalSessionReply(operation: CredentialOperation, input: unknown): CredentialRecord;
export function captureLocalSessionReply(operation: CredentialOperation, input: unknown): CredentialRecord {
  if (oidcOwnerOperation(operation)) return captureOidcOwnerReply(operation, input);
  if (automationTokenOperation(operation)) return captureAutomationTokenReply(operation, input);
  const value = captureSessionRecord(input);
  if (operation.kind === 'saveLocalSession')
    requireRule(
      value.version === operation.expectedVersion + 1 &&
        encodeCanonicalJson(value.session, 1024) === encodeCanonicalJson(operation.session, 1024),
    );
  return value;
}
export class LocalSessions {
  constructor(private readonly db: SqlConnection) {}
  execute(input: LocalSessionOperation): LocalSessionRecord;
  execute(input: CredentialOperation): CredentialRecord;
  execute(input: CredentialOperation): CredentialRecord {
    const operation = captureLocalSessionOperation(input);
    if (oidcOwnerOperation(operation))
      return transaction(this.db, () => captureOidcOwnerReply(operation, new OidcOwners(this.db).execute(operation)));
    if (automationTokenOperation(operation))
      return transaction(this.db, () =>
        captureAutomationTokenReply(operation, new AutomationTokens(this.db).execute(operation)),
      );
    return transaction(this.db, () => captureLocalSessionReply(operation, this.change(operation)));
  }
  /** The stored cell is bounded in SQL before parsing; any malformed row is `unavailable`. */
  private load(): LocalSessionRecord {
    const row = this.db
      .prepare(
        `SELECT ${sqlIntegerColumn('version')},session_json IS NULL absent,
      CASE WHEN length(CAST(session_json AS BLOB))<=${SESSION_JSON_BYTES} THEN session_json END session_json
      FROM local_browser_session WHERE id=1`,
      )
      .get();
    if (!row) return captureSessionRecord({ version: 0, session: null });
    if (row.absent !== 1 && typeof row.session_json !== 'string') throw new StorageError('unavailable');
    const session = row.absent === 1 ? null : storedJson(row.session_json as string);
    try {
      return captureSessionRecord({ version: row.version, session });
    } catch {
      throw new StorageError('unavailable');
    }
  }
  private change(operation: LocalSessionOperation): LocalSessionRecord {
    const current = this.load();
    if (operation.kind === 'loadLocalSession') return current;
    const json = operation.session === null ? null : encodeCanonicalJson(operation.session, 1024);
    if (
      current.version === operation.expectedVersion + 1 &&
      encodeCanonicalJson(current.session, 1024) === encodeCanonicalJson(operation.session, 1024)
    )
      return current;
    if (current.version !== operation.expectedVersion) throw new StorageError('conflict');
    if (current.version === 0)
      this.db.prepare('INSERT INTO local_browser_session(id,version,session_json) VALUES(1,1,?)').run(json);
    else this.db.prepare('UPDATE local_browser_session SET version=version+1,session_json=? WHERE id=1').run(json);
    return this.load();
  }
}

/** JSON encoding normalizes negative zero; inspect that one numeric field first. */
function rejectRawNegativeVersion(input: unknown): void {
  if (input && typeof input === 'object')
    requireRule(!Object.is(Object.getOwnPropertyDescriptor(input, 'expectedVersion')?.value, -0));
}

export { localBrowserSessionSchema } from '../migration014.js';
