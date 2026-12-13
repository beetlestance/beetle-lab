import { constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { INSTALLATION_RECEIPT_BYTES } from '@beetle/contracts/installation-generation';
import { regular } from './files.js';
import type { RecoveryIO } from './io.js';
import { sourcePaths } from './layout.js';
import type { SourceLayout } from './layout.js';
import { RecoveryError } from './types.js';

/**
 * Decision 044: a cold backup refuses an installation bound to a store it does not own, before
 * any lease, destination or copy. The selector (`config/configuration-state.json`, beside the
 * installation record) carries `stores` exactly when some store is external; the archive could
 * hold only local metadata that names objects in someone else's bucket, so nothing is archived.
 * The way back is `setup store move artefacts --to local`, then a backup. The selector's own
 * validity stays with the configuration loader that runs next.
 */
export async function refuseExternalStore(io: RecoveryIO, layout: SourceLayout): Promise<void> {
  const path = join(dirname(sourcePaths(layout).installation), 'configuration-state.json');
  const file = await io.acquireFile(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes: Uint8Array;
  try {
    const info = await io.issue(() => file.value.stat({ bigint: true }));
    regular(info, INSTALLATION_RECEIPT_BYTES, false);
    bytes = new Uint8Array(Number(info.size));
    const part = await io.issue(() => file.value.read(bytes, 0, bytes.length, 0));
    if (part.bytesRead !== bytes.length) throw new RecoveryError('integrity');
  } finally {
    await io.close(file);
  }
  let selector: unknown;
  try {
    selector = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new RecoveryError('integrity');
  }
  if (selector !== null && typeof selector === 'object' && Object.hasOwn(selector, 'stores'))
    throw new RecoveryError('external_store');
}
