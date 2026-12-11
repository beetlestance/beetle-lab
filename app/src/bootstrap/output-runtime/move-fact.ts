import { constants } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

/** Setup's projection of the settled data move into the backend data root (decision 038). */
export const MOVE_FACT_NAME = 'move.json';
const MAXIMUM_BYTES = 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * The ctime bound, in nanoseconds, under which a published output file counts as copied by the
 * data move. Absent file: this home never moved. Anything else malformed refuses startup.
 */
export async function readMoveBound(dataRoot: string): Promise<bigint | undefined> {
  let handle;
  try {
    handle = await open(
      join(dataRoot, MOVE_FACT_NAME),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined;
    throw new Error('Invalid move fact', { cause: error });
  }
  try {
    const info = await handle.stat({ bigint: true });
    invalidUnless(privateFile(info));
    const bytes = Buffer.alloc(Number(info.size));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    invalidUnless(bytesRead === bytes.length);
    return moveBound(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } finally {
    await handle.close();
  }
}
/** `{version: 1, operationId, movedAt}`, with exactly those keys. */
export function moveBound(value: unknown): bigint {
  const fact = value as { version?: unknown; operationId?: unknown; movedAt?: unknown } | null;
  const keys = fact !== null && typeof fact === 'object' ? Object.keys(fact).sort().join(',') : '';
  invalidUnless(keys === 'movedAt,operationId,version' && fact!.version === 1);
  invalidUnless(matches(UUID, fact!.operationId) && matches(INSTANT, fact!.movedAt));
  const milliseconds = Date.parse(fact!.movedAt as string);
  invalidUnless(Number.isSafeInteger(milliseconds) && new Date(milliseconds).toISOString() === fact!.movedAt);
  return BigInt(milliseconds) * 1_000_000n;
}
function invalidUnless(value: boolean): void {
  if (!value) throw new Error('Invalid move fact');
}
function matches(pattern: RegExp, value: unknown): boolean {
  return typeof value === 'string' && pattern.test(value);
}
function privateFile(info: BigIntStats): boolean {
  return (
    info.isFile() &&
    info.nlink === 1n &&
    info.uid === BigInt(process.getuid!()) &&
    (info.mode & 0o7777n) === 0o600n &&
    info.size <= BigInt(MAXIMUM_BYTES)
  );
}
