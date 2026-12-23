/**
 * The part of an API client that does not depend on who is calling: every method is an ordinary `/api/v2`
 * request with the headers it was given. The MCP server uses it; a command line could too.
 */
import { createApiClient } from '../client/index.js';
import type { ApiClient } from '../client/types.js';
import type { InputTransferOptions } from '../input-transfer-types.js';

export { LabCallError, value } from './failure.js';
export type { LabFailure } from './failure.js';
export { startRun, waitForRun } from './runs.js';
export type { StartRun } from './runs.js';
export { applyCapacity, queuedOutgrown } from './capacity.js';
export type { CapacityChange, CapacityOutcome, PoolAmounts, QueuedSize } from './capacity.js';
export { uploadInput, exportRunScript } from './files.js';
export type { Upload, ScriptExport } from './files.js';

export interface LabClient {
  readonly api: ApiClient;
  /** For the byte routes: the same address, headers and fetch. */
  readonly transfer: InputTransferOptions;
}
export function createLabClient(options: InputTransferOptions): LabClient {
  return Object.freeze({ api: createApiClient(options), transfer: options });
}
