import { constants } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { MovedObjects } from '../../adapters/outbound/object-store/index.js';

/** Setup's projection of the settled data move into the backend data root (decision 038). */
export const MOVE_FACT_NAME = 'move.json';
/** Setup's projection of the latest artefact store move (decision 049). */
export const ARTEFACT_MOVE_FACT_NAME = 'artefact-move.json';
const MAXIMUM_BYTES = 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** An artefact move that has not switched the binding: the backend must not start (decision 049). */
export class StoreMoveRequiredError extends Error {
  readonly code = 'store_move_required';
  constructor() {
    super('Artefact store move unfinished');
    this.name = 'StoreMoveRequiredError';
  }
}
/** `backend/artefact-move.json`: the latest artefact move, `movedAt` null while copying. */
export interface ArtefactMoveFact {
  readonly operationId: string;
  readonly state: 'copying' | 'switched';
  readonly to: 'local' | 's3';
  /** Epoch milliseconds of the switch; null while copying. */
  readonly movedAtMs: number | null;
}
/** What a start needs from both facts: the removal bound for moved files, and moved S3 objects. */
export interface MovedOutputs {
  /** Decision 038 bound, the later of the data move and a switched artefact move, in nanoseconds. */
  readonly movedAtNs?: bigint;
  /** The switched artefact move into S3, whose copies keep their local identity. */
  readonly s3?: MovedObjects;
}

/** Reads one private fact of at most 1 KiB; undefined when absent, anything else malformed throws. */
async function readFact(dataRoot: string, name: string): Promise<unknown> {
  let handle;
  try {
    handle = await open(join(dataRoot, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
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
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } finally {
    await handle.close();
  }
}
/**
 * The ctime bound, in nanoseconds, under which a published output file counts as copied by the
 * data move. Absent file: this home never moved. Anything else malformed refuses startup.
 */
export async function readMoveBound(dataRoot: string): Promise<bigint | undefined> {
  const value = await readFact(dataRoot, MOVE_FACT_NAME);
  return value === undefined ? undefined : moveBound(value);
}
/** `{version: 1, operationId, movedAt}`, with exactly those keys. */
export function moveBound(value: unknown): bigint {
  const fact = value as { version?: unknown; operationId?: unknown; movedAt?: unknown } | null;
  invalidUnless(keys(fact) === 'movedAt,operationId,version' && fact!.version === 1);
  invalidUnless(matches(UUID, fact!.operationId));
  return BigInt(instant(fact!.movedAt)) * 1_000_000n;
}
/** The latest artefact move, or undefined when this installation never moved its artefacts. */
export async function readArtefactMove(dataRoot: string): Promise<ArtefactMoveFact | undefined> {
  const value = await readFact(dataRoot, ARTEFACT_MOVE_FACT_NAME);
  return value === undefined ? undefined : artefactMove(value);
}
/** `{version: 1, operationId, state, to, movedAt}`: `movedAt` null exactly while `copying`. */
export function artefactMove(value: unknown): ArtefactMoveFact {
  const fact = value as Record<string, unknown> | null;
  invalidUnless(keys(fact) === 'movedAt,operationId,state,to,version' && fact!.version === 1);
  invalidUnless(matches(UUID, fact!.operationId) && (fact!.to === 'local' || fact!.to === 's3'));
  invalidUnless(fact!.state === 'copying' ? fact!.movedAt === null : fact!.state === 'switched');
  return Object.freeze({
    operationId: fact!.operationId as string,
    state: fact!.state as ArtefactMoveFact['state'],
    to: fact!.to as ArtefactMoveFact['to'],
    movedAtMs: fact!.state === 'copying' ? null : instant(fact!.movedAt),
  });
}
/**
 * Both facts, read once per start. An artefact move still `copying` refuses with
 * `store_move_required`; the files moved back to disk are bounded by the later switch.
 */
export async function readMovedOutputs(dataRoot: string): Promise<MovedOutputs> {
  const data = await readMoveBound(dataRoot);
  const artefacts = await readArtefactMove(dataRoot);
  if (artefacts?.state === 'copying') throw new StoreMoveRequiredError();
  const switched = artefacts?.movedAtMs == null ? undefined : BigInt(artefacts.movedAtMs) * 1_000_000n;
  const bounds = [data, switched].filter((bound) => bound !== undefined);
  const movedAtNs = bounds.length ? bounds.reduce((later, bound) => (bound > later ? bound : later)) : undefined;
  return Object.freeze({
    ...(movedAtNs === undefined ? {} : { movedAtNs }),
    ...(artefacts?.to === 's3' && artefacts.movedAtMs !== null
      ? { s3: Object.freeze({ operationId: artefacts.operationId, movedAtMs: artefacts.movedAtMs }) }
      : {}),
  });
}
function instant(value: unknown): number {
  invalidUnless(matches(INSTANT, value));
  const milliseconds = Date.parse(value as string);
  invalidUnless(Number.isSafeInteger(milliseconds) && new Date(milliseconds).toISOString() === value);
  return milliseconds;
}
function keys(value: unknown): string {
  return value !== null && typeof value === 'object' ? Object.keys(value).sort().join(',') : '';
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
