import { join } from 'node:path';
import { INSTALLATION_RECEIPT_BYTES } from '@beetle/contracts/installation-generation';
import type { ArtefactStoreBinding } from '../../../app/src/bootstrap/store-binding.js';
import { MoveBlockedError, ProvisionError } from '../types.js';
import { canonical } from '../src/capture.js';
import type { Captured } from '../src/capture.js';
import { configurationStatePath } from '../src/configuration.js';
import { PrivateFiles } from '../src/files.js';
import { SELECTOR_VERSION, parse, readReceipt } from '../src/receipt.js';
import type { Receipt } from '../src/receipt.js';

async function pinned<T>(c: Captured, work: (files: PrivateFiles) => Promise<T>): Promise<T> {
  const files = new PrivateFiles(c);
  try {
    await files.pin(c.request.root);
    await files.pin(join(c.request.root, 'config'));
    return await work(files);
  } finally {
    await files.close();
  }
}
/** The selector; an unfinished capacity change is named rather than reported as damage. */
export function readSelector(c: Captured): Promise<Receipt> {
  return pinned(c, async (files) => {
    const raw = parse(await files.read(configurationStatePath(c.request.root), INSTALLATION_RECEIPT_BYTES));
    if ((raw as { phase?: unknown } | null)?.phase !== 'ready') throw new MoveBlockedError(['capacity_change']);
    return readReceipt(c, files);
  });
}
/** Whether the selector already records exactly `binding` (or, with undefined, no store). */
export function bound(receipt: Receipt, binding: ArtefactStoreBinding | undefined): boolean {
  if (binding === undefined) return receipt.stores === undefined;
  return receipt.stores !== undefined && canonical(receipt.stores.artefacts) === canonical(binding);
}
/**
 * The switch: one atomic selector rename that sets or removes `stores`, refused when the selector
 * changed since it was read under the leases. A staged temporary of this operation resumes.
 */
export async function publishStores(
  c: Captured,
  expected: Receipt,
  binding: ArtefactStoreBinding | undefined,
  operationId: string,
): Promise<void> {
  if (expected.version !== SELECTOR_VERSION) throw new ProvisionError('upgrade_required');
  await pinned(c, async (files) => {
    const current = await readReceipt(c, files);
    if (canonical(current) !== canonical(expected)) throw new ProvisionError('conflict');
    const { stores: _previous, ...rest } = current;
    void _previous;
    const value: Receipt = binding ? { ...rest, stores: { artefacts: binding } } : rest;
    await files.ready(value, `${operationId}-stores`, configurationStatePath(c.request.root), true);
  });
}
