import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ENGINE_LINK_MAX_FILES,
  ENGINE_LINK_MAX_FILE_BYTES,
  ENGINE_LINK_NAME,
  ENGINE_LINK_RESULT_FILE,
} from '@beetle/contracts/engine-link';
import type { EngineLinkUpload } from '@beetle/contracts/engine-link';

const ROOT = '/beetle/output';
const CHUNK = 262_144;
/** Output files in upload order: everything else first, the sealed result last. */
export async function listOutput(root = ROOT): Promise<string[]> {
  const found: string[] = [];
  await walk(root, '', 0, found);
  found.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
  if (found.length > ENGINE_LINK_MAX_FILES) throw new Error('output');
  return found;
}
const rank = (path: string): number => (path === ENGINE_LINK_RESULT_FILE ? 1 : 0);
async function walk(root: string, prefix: string, depth: number, found: string[]): Promise<void> {
  const dir = await opendir(join(root, prefix));
  for await (const entry of dir) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (!ENGINE_LINK_NAME.test(entry.name)) throw new Error('output');
    if (entry.isDirectory() && depth < 1) await walk(root, path, depth + 1, found);
    else if (entry.isFile()) found.push(path);
    else throw new Error('output');
    if (found.length > ENGINE_LINK_MAX_FILES) throw new Error('output');
  }
}
async function openRegular(path: string): Promise<{ handle: FileHandle; size: number }> {
  const before = await lstat(path);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid!() ||
      stat.size > ENGINE_LINK_MAX_FILE_BYTES ||
      stat.ino !== before.ino ||
      stat.dev !== before.dev
    )
      throw new Error('output');
    return { handle, size: stat.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
async function digest(handle: FileHandle, size: number): Promise<string> {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(CHUNK);
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK, size - offset), offset);
    if (bytesRead === 0) throw new Error('output');
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest('hex');
}
/**
 * Sends one file: its path, size and SHA-256 first, then the bytes. The file is hashed before it is
 * sent and its identity checked again after, so a file that changes while it is read is torn, never sent as whole.
 */
export async function sendFile(
  path: string,
  send: (type: string, payload: Uint8Array | string) => Promise<void>,
  root = ROOT,
): Promise<EngineLinkUpload> {
  const { handle, size } = await openRegular(join(root, path));
  try {
    const sha256 = await digest(handle, size);
    await send('H', JSON.stringify({ path, size, sha256 }));
    const buffer = Buffer.alloc(CHUNK);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK, size - offset), offset);
      if (bytesRead === 0) throw new Error('output');
      await send('D', buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    if ((await handle.stat()).size !== size) throw new Error('output');
    await send('Z', '');
    return { path, size, sha256 };
  } finally {
    await handle.close();
  }
}
