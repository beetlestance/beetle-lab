import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateApi } from '@beetle/contracts/api';
import type { UpgradeHostRecord } from '@beetle/contracts/api';

/**
 * The host tool's record of the last upgrade operation, in the backend's private data
 * directory: the releases, the sealed backup, the health check and, once it ended, how. Only
 * the host tool writes it, with the services stopped, by atomic replace; the backend reads it
 * once at startup and reports it in the upgrade status. A rollback restores the root byte for
 * byte and then writes the record, so the backend that serves again can say why.
 */
export const UPGRADE_HOST_RECORD_FILE = 'upgrade-host.json';
export const UPGRADE_HOST_RECORD_BYTES = 4096;
export type { UpgradeHostRecord };

export class UpgradeHostRecordError extends Error {
  constructor() {
    super('Invalid upgrade host record');
    this.name = 'UpgradeHostRecordError';
  }
}
/** Strict parse of `{ version: 1, record }`: unknown fields and free text are refused, never repaired. */
export function parseUpgradeHostRecord(text: string): UpgradeHostRecord {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new UpgradeHostRecordError();
  }
  const envelope = value as { version?: unknown; record?: unknown } | null;
  if (
    envelope === null ||
    typeof envelope !== 'object' ||
    Array.isArray(envelope) ||
    Object.keys(envelope).sort().join() !== 'record,version' ||
    envelope.version !== 1
  )
    throw new UpgradeHostRecordError();
  const checked = validateApi('UpgradeHostRecord', envelope.record);
  if (!checked.ok) throw new UpgradeHostRecordError();
  return Object.freeze(checked.value);
}
/** Canonical bytes for the host tool's atomic write; refuses a record the backend could not read. */
export function encodeUpgradeHostRecord(record: UpgradeHostRecord): Uint8Array {
  const text = JSON.stringify({ version: 1, record });
  if (Buffer.byteLength(text) > UPGRADE_HOST_RECORD_BYTES) throw new UpgradeHostRecordError();
  parseUpgradeHostRecord(text);
  return Buffer.from(text);
}
/** A missing file means no operation was recorded. */
export async function readUpgradeHostRecord(directory: string): Promise<UpgradeHostRecord | null> {
  let bytes: Buffer;
  try {
    bytes = await readFile(join(directory, UPGRADE_HOST_RECORD_FILE));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (bytes.length > UPGRADE_HOST_RECORD_BYTES) throw new UpgradeHostRecordError();
  return parseUpgradeHostRecord(bytes.toString('utf8'));
}
