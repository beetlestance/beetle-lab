import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { INSTALLATION_RECEIPT_BYTES } from '@beetle/contracts/installation-generation';
import { PrivateFileReader, nativeFiles } from './agent-config/private-file.js';
import { captureStoreBinding } from './store-binding.js';
import type { StoreBinding } from './store-binding.js';
const reader = new PrivateFileReader(nativeFiles);
export const receiptDigest = (value: string) => createHash('sha256').update(value).digest('hex');
async function read(path: string): Promise<string | undefined> {
  if (reader.failed) throw new Error('Installation receipt cleanup failed');
  try {
    await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      throw new Error('Installation receipt is required', { cause: error });
    throw error;
  }
  const bytes = await reader.read(path, INSTALLATION_RECEIPT_BYTES);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally {
    bytes.fill(0);
  }
}
/** Rechecked under the serving lease to refuse stale pre-maintenance configuration. */
export async function captureInstallationReceipt(configPath: string, receiptPath?: string) {
  const path = receiptPath ?? join(dirname(configPath), 'configuration-state.json');
  const original = await read(path);
  const value: unknown = original === undefined ? undefined : JSON.parse(original);
  return {
    value,
    async assertCurrent() {
      if ((await read(path)) !== original) throw new Error('Installation configuration changed during startup');
    },
  };
}
/**
 * The selector's recorded store binding (decision 044), or undefined for a local installation.
 * Only selector version 2 or later may carry one; anything malformed is refused, never ignored.
 */
export function recordedStores(receipt: unknown, installationId: string): StoreBinding | undefined {
  if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) return undefined;
  if (!Object.hasOwn(receipt, 'stores')) return undefined;
  const value = receipt as Record<string, unknown>;
  if (value.version !== 2 && value.version !== 3) throw new Error('Store binding requires selector version 2');
  return captureStoreBinding(value.stores, installationId);
}
