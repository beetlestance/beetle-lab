import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { LocalInputBytes } from '../adapters/outbound/files/inputs/index.js';
import type { S3InputBytes } from '../adapters/outbound/object-store/index.js';
import type { InputRecord } from '../ports/inputs.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
async function names(directory: string, pattern: RegExp): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => pattern.test(entry.name)).map((entry) => entry.name);
}
async function* published(root: string): AsyncGenerator<InputRecord> {
  for (const organizationId of await names(root, UUID))
    for (const workspaceId of await names(join(root, organizationId), UUID))
      for (const id of await names(join(root, organizationId, workspaceId), UUID)) {
        const directory = join(root, organizationId, workspaceId, id);
        for (const sha256 of await names(directory, SHA256)) {
          const info = await stat(join(directory, sha256));
          if (!info.isFile()) continue;
          yield {
            scope: { kind: 'workspace', organizationId, workspaceId },
            id,
            sha256,
            bytes: info.size,
            offset: info.size,
            state: 'published',
          } as InputRecord;
        }
      }
}
/**
 * Decision 044: with an artefact store bound, the store holds the only published copy of an input.
 * Inputs an installation published to local disk before the move are verified, put in the store
 * and removed from disk, one at a time. A failure leaves the file where it is (reads still fall
 * back to it) and the next start tries again.
 */
export async function adoptLocalInputs(
  root: string,
  local: LocalInputBytes,
  store: S3InputBytes,
  signal?: AbortSignal,
): Promise<number> {
  let moved = 0;
  const context = { freeSpaceReserveBytes: 0, ...(signal ? { signal } : {}) };
  for await (const record of published(root)) {
    try {
      const chunks: Uint8Array[] = [];
      const range = { start: 0, endExclusive: record.bytes };
      await local.read(record, range, { write: async (chunk) => void chunks.push(chunk) }, context).result;
      await store.adopt(record, Buffer.concat(chunks), context).result;
      await local.remove({ ...record, state: 'deleting' }, context).result;
      moved += 1;
    } catch {
      /* Left for the next start. */
    }
  }
  return moved;
}
