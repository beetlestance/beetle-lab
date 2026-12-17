import { encodeCanonicalJson } from '@beetle/contracts';
import type { SqlConnection } from '../connection.js';
import type { OidcOwner, OidcOwnerOperation, OidcOwnerRecord } from '../../../../ports/oidc-owner.js';
import {
  captureOidcOwner,
  captureOidcOwnerRecord,
  OIDC_OWNER_JSON_BYTES,
} from '../../../../domain/oidc-owner/index.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { boundedCopy } from '../input-values.js';
import { StorageError } from '../protocol.js';
import { sqlIntegerColumn } from '../sql-columns.js';

/** Worker message and reply bound for an owner operation. */
export const OIDC_OWNER_MESSAGE_BYTES = 7168;
/** Decision 058: the one OIDC owner row (migration 052), written by compare-and-swap only. */
export function oidcOwnerOperation(input: unknown): input is OidcOwnerOperation {
  const descriptor = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'kind') : undefined;
  return (
    !!descriptor && 'value' in descriptor && ['loadOidcOwner', 'saveOidcOwner'].includes(descriptor.value as string)
  );
}
export function captureOidcOwnerOperation(input: unknown): OidcOwnerOperation {
  if (input && typeof input === 'object')
    requireRule(!Object.is(Object.getOwnPropertyDescriptor(input, 'expectedVersion')?.value, -0));
  const value = boundedCopy(input, OIDC_OWNER_MESSAGE_BYTES) as OidcOwnerOperation & { messageId?: number };
  requireRule(oidcOwnerOperation(value));
  requireClosedMessage(value);
  if (value.kind === 'loadOidcOwner') return { kind: value.kind };
  requireRule(
    Number.isSafeInteger(value.expectedVersion) &&
      value.expectedVersion >= 0 &&
      value.expectedVersion < Number.MAX_SAFE_INTEGER,
  );
  const owner = captureOidcOwner(value.owner);
  requireRule(owner !== null);
  return { kind: value.kind, expectedVersion: value.expectedVersion, owner };
}
/** Exactly the operation's keys, plus an optional positive `messageId`. */
function requireClosedMessage(value: OidcOwnerOperation & { messageId?: number }): void {
  const keys = [
    'kind',
    ...(value.kind === 'saveOidcOwner' ? ['expectedVersion', 'owner'] : []),
    ...(Object.hasOwn(value, 'messageId') ? ['messageId'] : []),
  ];
  requireRule(Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
  if (Object.hasOwn(value, 'messageId')) requireRule(Number.isSafeInteger(value.messageId) && value.messageId! > 0);
}
export function captureOidcOwnerReply(operation: OidcOwnerOperation, input: unknown): OidcOwnerRecord {
  const value = captureOidcOwnerRecord(input);
  if (operation.kind === 'saveOidcOwner')
    requireRule(value.version === operation.expectedVersion + 1 && same(value.owner, operation.owner));
  return value;
}
function same(left: OidcOwner | null, right: OidcOwner | null): boolean {
  return encodeCanonicalJson(left, OIDC_OWNER_JSON_BYTES) === encodeCanonicalJson(right, OIDC_OWNER_JSON_BYTES);
}
export class OidcOwners {
  constructor(private readonly db: SqlConnection) {}
  execute(operation: OidcOwnerOperation): OidcOwnerRecord {
    const current = this.load();
    if (operation.kind === 'loadOidcOwner') return current;
    // A replayed save whose write already committed answers its own result.
    if (current.version === operation.expectedVersion + 1 && same(current.owner, operation.owner)) return current;
    if (current.version !== operation.expectedVersion) throw new StorageError('conflict');
    const { issuer, subject, ownerEmail, email, name, claimedAt } = operation.owner;
    const values = [issuer, subject, ownerEmail, email, name, claimedAt];
    if (current.version === 0)
      this.db
        .prepare(
          'INSERT INTO oidc_owner(id,version,issuer,subject,owner_email,email,name,claimed_at) VALUES(1,1,?,?,?,?,?,?)',
        )
        .run(...values);
    else
      this.db
        .prepare(
          'UPDATE oidc_owner SET version=version+1,issuer=?,subject=?,owner_email=?,email=?,name=?,claimed_at=? WHERE id=1',
        )
        .run(...values);
    return this.load();
  }
  /** Any malformed row is `unavailable`. */
  private load(): OidcOwnerRecord {
    const row = this.db
      .prepare(
        `SELECT ${sqlIntegerColumn('version')},issuer,subject,owner_email,email,name,claimed_at FROM oidc_owner WHERE id=1`,
      )
      .get();
    if (!row) return captureOidcOwnerRecord({ version: 0, owner: null });
    try {
      return captureOidcOwnerRecord({
        version: row.version,
        owner: {
          issuer: row.issuer,
          subject: row.subject,
          ownerEmail: row.owner_email,
          email: row.email,
          name: row.name,
          claimedAt: row.claimed_at,
        },
      });
    } catch {
      throw new StorageError('unavailable');
    }
  }
}
