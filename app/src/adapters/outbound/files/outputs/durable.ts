import type { OutputBinding } from '../../../../domain/output-owner/index.js';
import type { OutputFileRecord } from '../../../../ports/output-bytes.js';
import type { PhysicalFile, Roots } from '../custody/index.js';
import { identity } from './identity.js';
import { fail } from './errors.js';

/**
 * Published reads after the device or inode numbers moved (decision 029): Docker Desktop's
 * VirtioFS renumbers inodes across VM restarts, and an upgrade rollback restores copies.
 * The recorded identity binds the original inode, so it can no longer match. A read then
 * proves the durable facts instead (size, owner, mode, single link and the sealed SHA-256)
 * and pins the live physical identity for the rest of this start. Within one start the
 * physical check stays exact; the recorded identity is never rewritten.
 */
const PINS_PER_START = 4096;
const pins = new WeakMap<Roots, Map<string, string>>();

export async function matchPublishedRead(
  file: PhysicalFile,
  roots: Roots,
  record: OutputFileRecord<OutputBinding>,
): Promise<void> {
  await file.verify();
  const live = identity(record, roots, await file.handle.stat({ bigint: true }), true);
  const pinned = pins.get(roots)?.get(record.artifact.token);
  if (live !== record.artifact.identity && live !== pinned) {
    await proveDurable(file, roots, record);
    if (identity(record, roots, await file.handle.stat({ bigint: true }), true) !== live) fail('integrity');
    pin(roots, record.artifact.token, live);
  }
  await file.verify();
}

/**
 * Removal authority for a published file the settled data move copied (decision 038). The
 * copy has a new inode under a new root, so its recorded identity cannot match. It qualifies
 * only when its status last changed no later than the move settled and the durable facts
 * hold; a file changed or created after the move keeps the strict identity rule.
 */
export async function proveMoved(
  file: PhysicalFile,
  roots: Roots,
  record: OutputFileRecord<OutputBinding>,
  movedAtNs: bigint,
): Promise<void> {
  const before = await file.handle.stat({ bigint: true });
  if (before.ctimeNs > movedAtNs) fail('integrity');
  await proveDurable(file, roots, record);
  const after = await file.handle.stat({ bigint: true });
  if (
    after.ino !== before.ino ||
    after.dev !== before.dev ||
    after.size !== before.size ||
    after.mtimeNs !== before.mtimeNs ||
    after.ctimeNs !== before.ctimeNs
  )
    fail('integrity');
}

async function proveDurable(file: PhysicalFile, roots: Roots, record: OutputFileRecord<OutputBinding>): Promise<void> {
  const stat = await file.handle.stat({ bigint: true });
  const root = roots.published.stat;
  if (
    !stat.isFile() ||
    stat.nlink !== 1n ||
    stat.uid !== root.uid ||
    stat.gid !== root.gid ||
    (stat.mode & 0o7777n) !== 0o600n ||
    stat.dev !== root.dev
  )
    fail('integrity');
  await file.verifyContent({ bytes: record.artifact.bytes, sha256: record.artifact.sha256 });
}

function pin(roots: Roots, token: string, live: string): void {
  let map = pins.get(roots);
  if (!map) pins.set(roots, (map = new Map()));
  if (!map.has(token) && map.size >= PINS_PER_START) map.delete(map.keys().next().value as string);
  map.set(token, live);
}
