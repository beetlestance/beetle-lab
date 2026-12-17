import { join } from 'node:path';
import { INSTALLATION_RECEIPT_BYTES } from '@beetle/contracts/installation-generation';
import type { StoreBinding } from '../../../app/src/bootstrap/store-binding.js';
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
type StoreName = keyof StoreBinding;
/** Whether the selector already records exactly `binding` for `store` (or, with undefined, none). */
export function bound<K extends StoreName>(receipt: Receipt, store: K, binding: StoreBinding[K] | undefined): boolean {
  const recorded = receipt.stores?.[store];
  if (binding === undefined) return recorded === undefined;
  return recorded !== undefined && canonical(recorded) === canonical(binding);
}
/** The selector's `stores` with one store set or removed; undefined once neither is external. */
export function withStore<K extends StoreName>(
  stores: StoreBinding | undefined,
  store: K,
  binding: StoreBinding[K] | undefined,
): StoreBinding | undefined {
  const { [store]: _previous, ...rest } = stores ?? {};
  void _previous;
  const next: StoreBinding = binding === undefined ? rest : { ...rest, [store]: binding };
  return Object.keys(next).length ? next : undefined;
}
/**
 * The switch: one atomic selector rename that sets or removes one store's binding and keeps the
 * other's, refused when the selector changed since it was read under the leases. A staged
 * temporary of this operation resumes.
 */
export async function publishStores<K extends StoreName>(
  c: Captured,
  expected: Receipt,
  store: K,
  binding: StoreBinding[K] | undefined,
  operationId: string,
): Promise<void> {
  if (expected.version !== SELECTOR_VERSION) throw new ProvisionError('upgrade_required');
  await pinned(c, async (files) => {
    const current = await readReceipt(c, files);
    if (canonical(current) !== canonical(expected)) throw new ProvisionError('conflict');
    const { stores, ...rest } = current;
    const next = withStore(stores, store, binding);
    const value: Receipt = next ? { ...rest, stores: next } : rest;
    await files.ready(value, `${operationId}-stores`, configurationStatePath(c.request.root), true);
  });
}
