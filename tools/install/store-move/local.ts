import { constants } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { link } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { OutputBinding } from '../../../app/src/domain/output-owner/index.js';
import type { OutputFileRecord } from '../../../app/src/ports/output-bytes.js';
import { outputLocation } from '../../../app/src/adapters/outbound/files/outputs/paths.js';
import { ProvisionError } from '../types.js';
import { checkOperation, stat, syncDirectory, upgradeNative } from '../upgrade/files.js';
import type { Operation } from '../upgrade/files.js';

const CHUNK = 65_536;
const TEMPORARY = '.store-move';

/** The published root the backend's local store uses; it must exist (the backend created it). */
export function publishedRoot(backendData: string): string {
  return join(backendData, 'outputs', 'published');
}
/** `<published>/[exports/]<organisation>/<workspace>/<owner>/<attempt>/<token>`, as the local store names it. */
export function publishedPath(backendData: string, record: OutputFileRecord<OutputBinding>): string {
  const location = outputLocation(record);
  return join(publishedRoot(backendData), ...location.components, location.name);
}
async function closing<T>(handle: FileHandle, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } finally {
    await handle.close();
  }
}
/** Reads exactly `length` bytes at `position`; a short file is `integrity`. */
async function readExactly(handle: FileHandle, position: number, length: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(bytes, filled, length - filled, position + filled);
    if (bytesRead === 0) throw new ProvisionError('recovery_required');
    filled += bytesRead;
  }
  return bytes;
}
/** A published file as the backend's durable proof needs it: regular, one link, ours, 0600, sealed size. */
function sealedFile(info: BigIntStats, record: OutputFileRecord<OutputBinding>): boolean {
  return (
    info.isFile() &&
    info.nlink === 1n &&
    info.uid === BigInt(process.getuid!()) &&
    (info.mode & 0o7777n) === 0o600n &&
    info.size === BigInt(record.artifact.bytes)
  );
}
/** Hashes an open file whole and compares size and SHA-256 with the record. */
async function sameContent(handle: FileHandle, record: OutputFileRecord<OutputBinding>, operation: Operation) {
  const hash = createHash('sha256');
  for (let position = 0; position < record.artifact.bytes; position += CHUNK) {
    checkOperation(operation);
    hash.update(await readExactly(handle, position, Math.min(CHUNK, record.artifact.bytes - position)));
  }
  const after = await handle.stat({ bigint: true });
  return after.size === BigInt(record.artifact.bytes) && hash.digest('hex') === record.artifact.sha256;
}
/**
 * Decision 049: a local file under the record's name is the same artefact only with the sealed
 * size, mode and SHA-256. `undefined` when absent; `false` when something else is there.
 */
export async function sameLocalArtefact(
  path: string,
  record: OutputFileRecord<OutputBinding>,
  operation: Operation,
): Promise<boolean | undefined> {
  if (!(await stat(path))) return undefined;
  const handle = await upgradeNative.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  return closing(handle, async () => {
    if (!sealedFile(await handle.stat({ bigint: true }), record)) return false;
    return sameContent(handle, record, operation);
  });
}
/** The verified bytes of a local published file, read in chunks for an upload (`StagedSource`). */
export async function withLocalSource<T>(
  path: string,
  record: OutputFileRecord<OutputBinding>,
  work: (source: { bytes: number; read(position: number, length: number): Promise<Uint8Array> }) => Promise<T>,
): Promise<T> {
  let handle: FileHandle;
  try {
    handle = await upgradeNative.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (cause) {
    throw new ProvisionError('recovery_required', { cause });
  }
  return closing(handle, async () => {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.size !== BigInt(record.artifact.bytes))
      throw new ProvisionError('recovery_required');
    return work({ bytes: record.artifact.bytes, read: (position, length) => readExactly(handle, position, length) });
  });
}
/** Private 0700 directories below the published root, created one level at a time. */
async function parents(root: string, path: string): Promise<void> {
  const missing: string[] = [];
  for (let directory = dirname(path); directory !== root; directory = dirname(directory)) {
    if (!directory.startsWith(root + '/')) throw new ProvisionError('unsafe_root');
    const info = await stat(directory);
    if (info) {
      if (!info.isDirectory() || info.isSymbolicLink()) throw new ProvisionError('unsafe_root');
      break;
    }
    missing.unshift(directory);
  }
  for (const directory of missing) {
    await upgradeNative.mkdir(directory, { mode: 0o700 });
    await syncDirectory(dirname(directory));
  }
}
async function writeAll(handle: FileHandle, bytes: Uint8Array, position: number): Promise<void> {
  let written = 0;
  while (written < bytes.length) {
    const result = await handle.write(bytes, written, bytes.length - written, position + written);
    if (result.bytesWritten < 1) throw new ProvisionError('io');
    written += result.bytesWritten;
  }
}
/**
 * Writes the streamed bytes of one artefact to its published name: an exclusive 0600 sibling,
 * fsync, a no-overwrite link and the sibling's removal, then the directory's fsync. Bytes stream
 * in bounded chunks; the source verifies the whole SHA-256 before it returns.
 */
export async function placeLocal(
  backendData: string,
  record: OutputFileRecord<OutputBinding>,
  fill: (write: (bytes: Uint8Array) => Promise<void>) => Promise<void>,
): Promise<void> {
  const root = publishedRoot(backendData);
  const info = await stat(root);
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new ProvisionError('recovery_required');
  const path = publishedPath(backendData, record);
  await parents(root, path);
  const temporary = path + TEMPORARY;
  if (await stat(temporary)) await upgradeNative.unlink(temporary);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
  const handle = await upgradeNative.open(temporary, flags, 0o600);
  await closing(handle, async () => {
    let position = 0;
    await fill(async (bytes) => {
      await writeAll(handle, bytes, position);
      position += bytes.length;
    });
    if (position !== record.artifact.bytes) throw new ProvisionError('recovery_required');
    await handle.sync();
  });
  await link(temporary, path);
  await upgradeNative.unlink(temporary);
  await syncDirectory(dirname(path));
}
