import { constants } from 'node:fs';
import { chmod, open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { ENGINE_LINK_MAX_FILE_BYTES, ENGINE_LINK_NAME } from '@beetle/contracts/engine-link';
import type { EngineLinkKind } from '@beetle/contracts/engine-link';
import type { Frame } from './frames.js';

const roots: Record<EngineLinkKind, string> = { input: '/beetle/input', secret: '/beetle/secrets' };
interface Header {
  readonly kind: EngineLinkKind;
  readonly name: string;
  readonly size: number;
}
function header(payload: Buffer): Header {
  const value = JSON.parse(payload.toString('utf8')) as Partial<Header>;
  if (
    (value.kind !== 'input' && value.kind !== 'secret') ||
    typeof value.name !== 'string' ||
    !ENGINE_LINK_NAME.test(value.name) ||
    !Number.isSafeInteger(value.size) ||
    value.size! < 0 ||
    value.size! > ENGINE_LINK_MAX_FILE_BYTES
  )
    throw new Error('input');
  return value as Header;
}
/**
 * Writes the files the agent hands down into the engine's own input and secret folders, as this
 * process's user. Runs before k6 exists, so nothing here is reachable by it. The reporter that
 * holds the token only ever sees the bytes, not the folders.
 */
export async function receiveInputs(frames: AsyncIterator<Frame>): Promise<void> {
  const state: Received = { writable: new Set() };
  try {
    for (;;) {
      const next = await frames.next();
      if (next.done) throw new Error('input');
      if (await accept(state, next.value)) return;
    }
  } finally {
    await state.file?.handle.close().catch(() => undefined);
  }
}
interface Received {
  readonly writable: Set<EngineLinkKind>;
  file?: { handle: FileHandle; header: Header; written: number } | undefined;
}
async function seal(state: Received): Promise<true> {
  for (const kind of state.writable) await chmod(roots[kind], 0o500);
  return true;
}
/** Applies one frame; true once the agent has said it sent everything. */
async function accept(state: Received, { type, payload }: Frame): Promise<boolean> {
  const { file } = state;
  if (type === 'S' && !file) return seal(state);
  if (type === 'H' && !file) state.file = await begin(header(payload), state.writable);
  else if (type === 'D' && file) file.written += await write(file.handle, payload, file);
  else if (type === 'Z' && file && file.written === file.header.size) {
    await file.handle.sync();
    await file.handle.close();
    state.file = undefined;
  } else throw new Error('input');
  return false;
}
async function begin(value: Header, writable: Set<EngineLinkKind>) {
  const root = roots[value.kind];
  if (!writable.has(value.kind)) {
    await chmod(root, 0o700);
    writable.add(value.kind);
  }
  const handle = await open(join(root, value.name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o400);
  return { handle, header: value, written: 0 };
}
async function write(handle: FileHandle, payload: Buffer, file: { header: Header; written: number }): Promise<number> {
  if (file.written + payload.length > file.header.size) throw new Error('input');
  await handle.write(payload);
  return payload.length;
}
