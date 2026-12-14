import type { FastifyInstance } from 'fastify';
import { ApiFault } from '../adapters/inbound/http/api-errors.js';
import { fileStall } from './storage-health.js';
import type { StorageStall } from './storage-health.js';
import { operationRoutes } from './upgrade-fence.js';
import { guardUpgrade } from './upgrade-gate.js';
import type { UpgradeGate } from './upgrade-gate.js';

/**
 * Operations that admit new work onto installation storage (decision 042): a run or its retry, an export,
 * a new upload and a retention apply, which starts output removals. Everything else passes:
 * reads, cancellation, an upload already staging (its chunks and seal), the drain and upgrade
 * controls, and changes that only touch the metadata database, which has its own watchdog.
 */
const admissions = new Set([
  'createRun',
  'retryRun',
  'createExport',
  'createRunExport',
  'createInput',
  'applyWorkspaceRetention',
]);
export const storageStallRefusals: ReadonlySet<string> = operationRoutes(admissions);

/**
 * While a file operation outside the metadata database is past its no-progress bound, refuses
 * new work before body parsing with the retryable 503 `storage_stalled`, as the upgrade fence
 * does, so a refused request writes nothing. Read per request: once the stalled operation
 * returns, admission reopens on its own. Work already admitted keeps running.
 */
export function protectStorageStall(server: FastifyInstance, stall: StorageStall = fileStall): void {
  server.addHook('onRequest', async (request) => {
    if (!storageStallRefusals.has(`${request.method} ${request.routeOptions.url}`)) return;
    if (stall() !== null) throw new ApiFault('storage_stalled');
  });
}

/**
 * Work whose outputs go to the external artefact store (decision 044): a run or its retry, an export and a
 * retention apply. Uploads stay local, so they are not refused for the store.
 */
const storeAdmissions = new Set([
  'createRun',
  'retryRun',
  'createExport',
  'createRunExport',
  'applyWorkspaceRetention',
]);
export const objectStoreRefusals: ReadonlySet<string> = operationRoutes(storeAdmissions);
/**
 * While the bound external artefact store does not answer, refuses new work with the retryable
 * 503 `storage_unavailable` before body parsing, so a refused request writes nothing. Read per
 * request; artefact reads are refused by the output runtime's reader with the same code.
 */
export function protectObjectStore(
  server: FastifyInstance,
  store: { stall(): 'object_store_unreachable' | null },
): void {
  server.addHook('onRequest', async (request) => {
    if (!objectStoreRefusals.has(`${request.method} ${request.routeOptions.url}`)) return;
    if (store.stall() !== null) throw new ApiFault('storage_unavailable');
  });
}

/**
 * The refusals of new work, in order: the upgrade fence first, so a fenced backend keeps
 * answering `upgrade_pending` whatever its storage does, then a storage stall, then an
 * unreachable external store.
 */
export async function guardAdmission(
  server: FastifyInstance,
  options: { readonly upgradeFence?: string; readonly upgradeControl?: string },
  store?: { stall(): 'object_store_unreachable' | null },
): Promise<UpgradeGate> {
  const gate = await guardUpgrade(server, options);
  protectStorageStall(server);
  if (store) protectObjectStore(server, store);
  return gate;
}
