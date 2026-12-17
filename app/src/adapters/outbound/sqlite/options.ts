import { validateFailureObserver } from './failure-diagnostic.js';
import { captureHistoricalIdentity } from './historical-native.js';
import { validateHistoricalMode } from './historical.js';
import { checkedBootstrap } from './input.js';
import { StorageError } from './protocol.js';
import type { Bootstrap } from './protocol.js';
import type { PostgresMetadataLocation } from '../postgres/worker.js';
export interface MetadataOptions extends Bootstrap {
  readonly onFailure?: ((error: StorageError) => void) | undefined;
  readonly readOnly?: true;
  readonly historicalIdentity?: string;
  path: string;
  /** Trusted matched compiled worker entrypoint supplied by the composition root. */
  workerUrl: URL;
  /**
   * Plan P5: open the metadata in Postgres through the helper thread instead of `path`. The
   * composition root sets it only from a recorded store binding; never for historical reads.
   */
  readonly postgres?: PostgresMetadataLocation;
  /** Includes in-flight work; maximum 64. Close has one reserved slot. */
  queueLimit?: number;
}
function validateLocation(options: MetadataOptions): void {
  if (
    typeof options.path !== 'string' ||
    !options.path ||
    options.path === ':memory:' ||
    options.path.length > 4096 ||
    !(options.workerUrl instanceof URL) ||
    options.workerUrl.protocol !== 'file:'
  )
    throw new StorageError('invalid_input');
  if (options.postgres !== undefined) validatePostgres(options);
}
function validatePostgres(options: MetadataOptions): void {
  const location = options.postgres;
  let helper: URL | undefined;
  try {
    helper = new URL(location?.helperUrl ?? '');
  } catch {
    helper = undefined;
  }
  if (options.readOnly || helper?.protocol !== 'file:' || typeof location?.settings !== 'object')
    throw new StorageError('invalid_input');
}
export function validateOptions(options: MetadataOptions): Bootstrap {
  validateFailureObserver(options.onFailure, new StorageError('invalid_input'));
  const limit = options.queueLimit ?? 32;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64) throw new StorageError('invalid_input');
  validateLocation(options);
  validateHistoricalMode(options.readOnly, options.runtime);
  captureHistoricalIdentity(options.readOnly, options.historicalIdentity);
  try {
    return checkedBootstrap({
      installation: options.installation,
      runtime: options.runtime,
      ...(options.runs === undefined ? {} : { runs: options.runs }),
      ...(options.exports === undefined ? {} : { exports: options.exports }),
      runtimeTtlMs: options.runtimeTtlMs ?? 5000,
    });
  } catch {
    throw new StorageError('invalid_input');
  }
}
