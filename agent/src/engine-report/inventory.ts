import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ENGINE_LINK_MAX_FILES, ENGINE_LINK_MAX_FILE_BYTES, ENGINE_LINK_NAME } from '@beetle/contracts/engine-link';
import type { EngineLinkDownload, EngineLinkKind } from '@beetle/contracts/engine-link';

/** The agent's own staged folders hold what the engine needs; it reads them here and never mounts them. */
export async function inventory(
  folders: Readonly<{ input: string; secrets?: string }>,
): Promise<readonly EngineLinkDownload[]> {
  const files: EngineLinkDownload[] = [];
  for (const [kind, folder] of [
    ['input', folders.input],
    ['secret', folders.secrets],
  ] as const) {
    if (folder === undefined) continue;
    for (const name of (await readdir(folder)).sort()) files.push(await describe(kind, folder, name));
  }
  if (files.length > ENGINE_LINK_MAX_FILES) throw new Error('inventory');
  return files;
}
async function describe(kind: EngineLinkKind, folder: string, name: string): Promise<EngineLinkDownload> {
  if (!ENGINE_LINK_NAME.test(name)) throw new Error('inventory');
  const handle = await openStaged(join(folder, name));
  try {
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false, start: 0 }) as AsyncIterable<Buffer>) {
      hash.update(chunk);
      size += chunk.length;
    }
    return { kind, name, size, sha256: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}
async function openStaged(path: string) {
  const before = await lstat(path);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const stat = await handle.stat();
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > ENGINE_LINK_MAX_FILE_BYTES ||
    stat.ino !== before.ino ||
    stat.dev !== before.dev
  ) {
    await handle.close();
    throw new Error('inventory');
  }
  return handle;
}
/** A staged file as a stream; the file is the one the inventory described, opened without following links. */
export async function staged(folder: string, name: string) {
  if (!ENGINE_LINK_NAME.test(name)) throw new Error('inventory');
  const handle = await openStaged(join(folder, name));
  return { handle, stream: handle.createReadStream({ autoClose: true, start: 0 }) };
}
