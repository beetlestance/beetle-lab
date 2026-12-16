import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';
import { expectAdmitted, guardState } from '../guard-state/index.js';
export interface AckPermit {
  readonly deletionId: string;
  readonly body: string;
  readonly digest: string;
  readonly logicalBytes: number;
}
/** The row as the trigger sees it: deletion_id, body_json, reply_digest, logical_bytes. */
export type AckRow = readonly [unknown, unknown, unknown, unknown];
const registered = new WeakSet<SqlConnection>();
/** SQLite only: the exact permit the defence-in-depth trigger callback compares against. */
const permits = new WeakMap<SqlConnection, Readonly<AckPermit>>();
/** The one comparison both the pre-insert check and the SQLite trigger callback make. */
export function ackRowAllowed(permit: Readonly<AckPermit> | undefined, row: AckRow): boolean {
  const [id, body, digest, bytes] = row;
  return (
    !!permit &&
    id === permit.deletionId &&
    body === permit.body &&
    digest === permit.digest &&
    bytes === permit.logicalBytes
  );
}
/** Pre-insert check: refuses as `cleanup_ack_insert` would, before the statement runs. */
export function admitCleanupAck(permit: Readonly<AckPermit>, row: AckRow): void {
  expectAdmitted(ackRowAllowed(permit, row), 'cleanup ACK requires validated transaction');
}
/** Trusted metadata transaction only. SQL has no way to create this context. */
export function registerCleanupAckValidation(db: SqlConnection): void {
  if (registered.has(db)) return;
  db.function('backend_cleanup_ack_authorized', { deterministic: false }, (id, body, digest, bytes) =>
    guardState(db).flag('cleanup_ack') === 'insert' && ackRowAllowed(permits.get(db), [id, body, digest, bytes])
      ? 1
      : 0,
  );
  registered.add(db);
}
function capture(input: AckPermit): Readonly<AckPermit> {
  const { deletionId, body, digest, logicalBytes } = input;
  if (
    typeof body !== 'string' ||
    body.length > 4096 ||
    Buffer.byteLength(body) > 4096 ||
    logicalBytes !== Buffer.byteLength(body) + 512
  )
    throw new StorageError('invalid_input');
  if (
    typeof deletionId !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(deletionId) ||
    typeof digest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(digest)
  )
    throw new StorageError('invalid_input');
  return Object.freeze({ deletionId, body, digest, logicalBytes });
}
/** One fixed synchronous INSERT; no callback, await or permit escapes this window. */
export function insertCleanupAck(db: SqlConnection, input: AckPermit): void {
  if (!registered.has(db)) throw new StorageError('unavailable');
  const guards = guardState(db);
  if (!db.isTransaction || guards.flag('cleanup_ack') !== null) throw new StorageError('conflict');
  const permit = capture(input);
  const row = [permit.deletionId, permit.body, permit.digest, permit.logicalBytes] as const;
  admitCleanupAck(permit, row);
  guards.raise('cleanup_ack', 'insert', [permit.deletionId]);
  permits.set(db, permit);
  try {
    const result = db
      .prepare(
        `INSERT INTO backend_output_cleanup_acks(deletion_id,version,body_json,reply_digest,logical_bytes)
   VALUES(?,1,?,?,?)`,
      )
      .run(...row);
    if (result.changes !== 1) throw new StorageError('unavailable');
  } finally {
    permits.delete(db);
    guards.clear('cleanup_ack');
  }
}
