import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { dirname, join } from 'node:path';
import { ENGINE_LINK_MAX_FILE_BYTES, ENGINE_LINK_PATH, ENGINE_LINK_SHA256 } from '@beetle/contracts/engine-link';
import type { EngineLinkUpload } from '@beetle/contracts/engine-link';

export type UploadFailure = 'invalid' | 'torn' | 'budget' | 'io';
export class UploadError extends Error {
  constructor(readonly reason: UploadFailure) {
    super(`Engine upload ${reason}`);
  }
}
export interface UploadBudget {
  /** Bytes the output folder may still take; counted as they arrive, before the guard's next scan. */
  remaining(): number;
  charge(bytes: number): void;
}
const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;
/**
 * Takes one file from the request into the staged output folder as `<name>.part-<index>`, and renames
 * it into place only when its size and SHA-256 match what the engine declared. A torn upload leaves no
 * file under its real name, and never the sealed result, so collection finds the set incomplete.
 */
export interface UploadRequest {
  readonly folder: string;
  readonly index: number;
  readonly path: string;
  readonly declaredSha256: string;
  readonly declaredSize: number;
  readonly body: IncomingMessage;
  readonly budget: UploadBudget;
}
function requireDeclaration({ path, declaredSize, declaredSha256 }: UploadRequest): void {
  const sized = Number.isSafeInteger(declaredSize) && declaredSize >= 0 && declaredSize <= ENGINE_LINK_MAX_FILE_BYTES;
  if (!ENGINE_LINK_PATH.test(path) || !ENGINE_LINK_SHA256.test(declaredSha256) || !sized)
    throw new UploadError('invalid');
}
/** Streams the body into the part file, counting each chunk, and refuses anything but the declared bytes. */
async function stream(input: UploadRequest, handle: FileHandle): Promise<void> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of input.body as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > input.declaredSize) throw new UploadError('torn');
    input.budget.charge(chunk.length);
    hash.update(chunk);
    await handle.write(chunk);
  }
  if (!input.body.complete || size !== input.declaredSize || hash.digest('hex') !== input.declaredSha256)
    throw new UploadError('torn');
  await handle.sync();
}
export async function receiveFile(input: UploadRequest): Promise<EngineLinkUpload> {
  requireDeclaration(input);
  if (input.declaredSize > input.budget.remaining()) throw new UploadError('budget');
  const final = join(input.folder, input.path);
  const part = join(input.folder, `.part-${input.index}`);
  await place(input.folder, final);
  const handle = await open(
    part,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    FILE_MODE,
  ).catch(() => {
    throw new UploadError('io');
  });
  try {
    await stream(input, handle);
    await handle.close();
    await rename(part, final);
    return { path: input.path, size: input.declaredSize, sha256: input.declaredSha256 };
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(part).catch(() => undefined);
    if (error instanceof UploadError) throw error;
    throw new UploadError((error as Error).message === 'budget' ? 'budget' : 'torn');
  }
}
/** The target must be new, and its folder is made here, so an upload can never replace or climb. */
async function place(root: string, final: string): Promise<void> {
  const folder = dirname(final);
  try {
    if (folder !== root) await mkdir(folder, { mode: DIRECTORY_MODE });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new UploadError('io');
  }
  const exists = await lstat(final).then(
    () => true,
    () => false,
  );
  if (exists) throw new UploadError('invalid');
}
