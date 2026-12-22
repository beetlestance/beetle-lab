import type { SqlConnection } from './connection.js';
import type { Operation } from './protocol.js';
import { StorageError } from './protocol.js';
const historical = new WeakSet<SqlConnection>();
export function markHistorical(db: SqlConnection): void {
  historical.add(db);
}
export function isHistorical(db: SqlConnection): boolean {
  return historical.has(db);
}
const reads = new Set<Operation['kind']>([
  'close',
  'get',
  'list',
  'getSettings',
  'getSettingsIdentity',
  'getOrganizationOverview',
  'getWorkspaceOverview',
  'getRun',
  'listRuns',
  'getRunResult',
  'getRunEvents',
  'getRunExecution',
  'listRunArtifacts',
  'getRunArtifact',
  'getRunStoppedHistory',
  'readLiveHistory',
  'getSuite',
  'getRevision',
  'listSuites',
  'listRevisions',
  'getInput',
  'listInputs',
  'listInputUsage',
  'inputStorage',
  'getExport',
  'getLatestRevisionExport',
  'getReadyRevisionExport',
  'listExports',
  'getPoolUsage',
  'getUnfinishedWork',
  'getMetadataUpgradePath',
  'getRunQueue',
]);
/** Deny by default before any private worker mutation or original/replay lookup. */
export function assertHistoricalRead(db: SqlConnection, operation: Operation): void {
  const exportRead = operation.kind === 'exportOutput' && operation.operation.method === 'published';
  if (historical.has(db) && !reads.has(operation.kind) && !exportRead) throw new StorageError('read_only');
}

export function validateHistoricalMode(readOnly: unknown, runtime: unknown): void {
  if (readOnly !== undefined && readOnly !== true) throw new StorageError('invalid_input');
  if (readOnly && runtime !== null) throw new StorageError('invalid_input');
}
