import { checkedSuiteOperation } from './suite-validation.js';
import {
  captureNamespaceBlockersOperation,
  captureNamespaceDeletionOperation,
  captureRetirementPreviewOperation,
} from './namespace-deletion/index.js';
import { retentionOperation, captureRetentionOperation, retentionReplyLimit } from './retention-wire/index.js';
import { settlementOperation, captureSettlementOperation } from './backend-settlement/index.js';
import { historyOperation, captureHistoryOperation } from './run-history/index.js';
import { exportOperation, captureExportOperation, exportReplyLimit, exportRequestLimit } from './export-wire.js';
import { localSessionOperation, captureLocalSessionOperation, credentialReplyLimit } from './local-session/index.js';
import { OIDC_OWNER_MESSAGE_BYTES } from './oidc-owner/index.js';
import { AUTOMATION_TOKEN_MESSAGE_BYTES } from './automation-token/index.js';
import { deletionOperation, captureDeletionOperation, deletionReplyLimit } from './output-deletion/index.js';
import { executionOperation, captureExecutionOperation } from './execution-binding/index.js';
import { artifactReadOperation, captureArtifactReadOperation } from './run-artifacts/index.js';
import { runEventsOperation, captureRunEventsOperation } from './run-events/index.js';
import { hasStoppedHistoryPayload, STOPPED_HISTORY_RPC_BYTES } from './stopped-history-rpc.js';
import { absenceOperation, captureAbsenceOperation } from './output-absence/index.js';
import { finalizationOperation, captureFinalizationOperation } from './output-finalization/index.js';
import { resultOperation, captureResultOperation } from './run-results/index.js';
import { artifactOperation } from './output-artifacts/index.js';
import { outputOperation, captureOutputOperation, outputReplyLimit } from './output-custody/index.js';
import { eventOperation, captureEventOperation, eventRequestLimit, eventReplyLimit } from './event-custody/index.js';
import { checkedRunOperation } from './run-validation.js';
import { statusOperation } from './installation-status/wire.js';
import {
  captureDispatchOperation,
  dispatchOperation,
  dispatchRequestLimit,
  dispatchReplyLimit,
} from './dispatch-wire.js';
import { checkedExportConfiguration, checkedRunConfiguration } from '../execution-profiles/index.js';
import { checkedInputOperation } from './input-validation.js';
import { MAX_MESSAGE_BYTES, boundedCopy, checkedScope, uuid, sha256, checkedJournalAuthority } from './input-values.js';
export { MAX_MESSAGE_BYTES, boundedCopy, checkedScope, uuid, sha256, lower, scopeKey } from './input-values.js';
import { validateApi } from '@beetle/contracts/api';
import { prepareNamespaceCommand } from '../../../application/namespaces/index.js';
import { prepareSettingsCommand } from '../../../application/settings/index.js';
import { ORGANIZATION_OVERVIEW_BYTES } from '../../../application/organization-overview/index.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import { StorageError } from './protocol.js';
import type { Bootstrap, EntityKey, ListQuery, Operation, RuntimeObservation } from './protocol.js';

function checkedObservationTime(observation: RuntimeObservation, ttl: number): void {
  const now = Date.now();
  requireRule(
    observation !== undefined &&
      Number.isSafeInteger(observation.observedAtMs) &&
      observation.observedAtMs >= 0 &&
      observation.observedAtMs <= now &&
      now - observation.observedAtMs < ttl,
  );
  requireRule(Number.isSafeInteger(now) && now >= 0 && now <= 8640000000000000);
  requireRule(
    Number.isSafeInteger(observation.expiresAtMs) &&
      observation.expiresAtMs > now &&
      observation.expiresAtMs <= 8640000000000000,
  );
}
function checkedExecution(execution: RuntimeObservation['execution']): void {
  requireRule(
    execution !== null &&
      typeof execution === 'object' &&
      Object.keys(execution).length === 2 &&
      Object.hasOwn(execution, 'stagingBytes') &&
      Object.hasOwn(execution, 'perRunStagingBytes'),
  );
  const maximum = Math.floor(Number.MAX_SAFE_INTEGER / 256);
  requireRule(
    Number.isSafeInteger(execution.stagingBytes) &&
      execution.stagingBytes > 0 &&
      execution.stagingBytes <= maximum &&
      Number.isSafeInteger(execution.perRunStagingBytes) &&
      execution.perRunStagingBytes > 0 &&
      execution.perRunStagingBytes <= execution.stagingBytes,
  );
}
export function checkedRuntime(observation: RuntimeObservation | null, ttl = 5000): void {
  if (observation === null) return;
  checkedJournalAuthority(observation.journalAuthority);
  checkedObservationTime(observation, ttl);
  checkedExecution(observation.execution);
  const runtime = observation.ceilings;
  requireRule(
    runtime !== undefined && validateApi('PoolCapacity', runtime.pool).ok && validateApi('Budget', runtime.perRun).ok,
  );
  requireRule(
    Array.isArray(runtime.supportedProfiles) &&
      runtime.supportedProfiles.length >= 1 &&
      runtime.supportedProfiles.length <= 32 &&
      new Set(runtime.supportedProfiles).size === runtime.supportedProfiles.length,
  );
  runtime.supportedProfiles.forEach((profile) => requireRule(validateApi('EngineProfile', profile).ok));
}
export function checkedBootstrap(input: Bootstrap): Bootstrap {
  const copy = boundedCopy(input);
  const record = copy.installation;
  uuid(record.id);
  requireRule(record.version === 1 && record.schemaVersion === 2);
  requireRule(validateApi('InstallationScope', record.scope).ok && validateApi('InstallationValues', record.values).ok);
  const ttl = copy.runtimeTtlMs ?? 5000;
  requireRule(Number.isSafeInteger(ttl) && ttl >= 1 && ttl <= 60000);
  checkedRuntime(copy.runtime, ttl);
  copy.runs = checkedRunConfiguration(copy.runs ?? { profiles: [], pendingLimit: 256 });
  copy.exports = checkedExportConfiguration(
    copy.exports ?? { profiles: [], pendingLimit: copy.runs.pendingLimit },
    copy.runs,
  );
  return boundedCopy(copy);
}
function checkedKey(key: EntityKey): void {
  checkedScope(key.scope);
  uuid(key.id);
  const expected = { organization: 'installation', workspace: 'organization', folder: 'workspace' };
  requireRule(expected[key.kind] === key.scope.kind);
}
function checkedList(query: ListQuery): void {
  checkedKey({ ...query, id: '00000000-0000-4000-8000-000000000000' });
  requireRule(Number.isSafeInteger(query.limit) && query.limit >= 1 && query.limit <= 100);
  if (query.kind === 'folder') {
    if (query.parentFolderId !== undefined) uuid(query.parentFolderId);
  } else requireRule(query.parentFolderId === undefined);
  if (query.cursor !== undefined) requireRule(typeof query.cursor === 'string' && query.cursor.length <= 1024);
}
function checkedNamespace(operation: Extract<Operation, { kind: 'namespace' }>): void {
  const command = operation.command;
  const names = {
    createOrganization: 'CreateOrganizationRequest',
    patchOrganization: 'PatchOrganizationRequest',
    createWorkspace: 'CreateWorkspaceRequest',
    patchWorkspace: 'PatchWorkspaceRequest',
    createFolder: 'CreateFolderRequest',
    patchFolder: 'PatchFolderRequest',
  } as const;
  requireRule(Object.hasOwn(names, command.kind) && validateApi(names[command.kind], command.request).ok);
  uuid(command.id);
  if (command.kind === 'createWorkspace') uuid(command.rootFolderId);
  requireRule(prepareNamespaceCommand(command, sha256).intentDigest === command.intentDigest);
}
function checkedSettings(operation: Extract<Operation, { kind: 'settings' }>): void {
  const command = operation.command;
  uuid(command.id);
  requireRule(command.kind === 'patchSettings');
  checkedScope(command.request.scope);
  const names = {
    installation: 'PatchInstallationSettingsRequest',
    organization: 'PatchOrganizationSettingsRequest',
    workspace: 'PatchWorkspaceSettingsRequest',
  } as const;
  requireRule(validateApi(names[command.request.scope.kind], command.request).ok);
  requireRule(prepareSettingsCommand({ ...command, digest: sha256 }).intentDigest === command.intentDigest);
}
function settingsRead(operation: Operation): boolean {
  if (operation.kind !== 'getSettings' && operation.kind !== 'getSettingsIdentity') return false;
  checkedScope(operation.scope);
  return true;
}
function checkedExtendedOperation(operation: Operation): boolean {
  if (historyOperation(operation)) {
    captureHistoryOperation(operation);
    return true;
  }
  if (checkedRunOperation(operation)) return true;
  if (checkedInputOperation(operation)) return true;
  if (suiteOperation(operation)) {
    checkedSuiteOperation(operation);
    return true;
  }
  return settingsRead(operation);
}
function checkedOperationKind(input: Operation): void {
  if (typeof dataProperty(input, 'kind') !== 'string') throw new StorageError('invalid_input');
}
export function checkedOperation(input: Operation, runtimeTtlMs = 5000): Operation {
  try {
    checkedOperationKind(input);
    if (retentionOperation(input)) return captureRetentionOperation(input);
    if (exportOperation(input)) return captureExportOperation(input);
    if (localSessionOperation(input)) return captureLocalSessionOperation(input);
    if (deletionOperation(input)) return captureDeletionOperation(input);
    if (executionOperation(input)) return captureExecutionOperation(input);
    if (artifactReadOperation(input)) return captureArtifactReadOperation(input);
    if (runEventsOperation(input)) return captureRunEventsOperation(input);
  } catch {
    throw new StorageError('invalid_input');
  }
  return checkedDeferredOperation(input, runtimeTtlMs);
}
function checkedDeferredOperation(input: Operation, runtimeTtlMs: number): Operation {
  if (input.kind === 'deleteNamespace') return captureNamespaceDeletionOperation(input);
  if (input.kind === 'getNamespaceBlockers') return captureNamespaceBlockersOperation(input);
  if (input.kind === 'getWorkspaceRetirementPreview') return captureRetirementPreviewOperation(input);
  if (settlementOperation(input)) {
    try {
      return captureSettlementOperation(input);
    } catch {
      throw new StorageError('invalid_input');
    }
  }
  if (absenceOperation(input)) return checkedAbsenceOperation(input);
  return checkedOutputOperation(input, runtimeTtlMs);
}
function checkedAbsenceOperation(input: Operation): Operation {
  try {
    return captureAbsenceOperation(input);
  } catch {
    throw new StorageError('invalid_input');
  }
}
function checkedOutputOperation(input: Operation, runtimeTtlMs: number): Operation {
  if (finalizationOperation(input)) {
    try {
      return captureFinalizationOperation(input);
    } catch {
      throw new StorageError('invalid_input');
    }
  }
  if (resultOperation(input)) {
    try {
      return captureResultOperation(input);
    } catch {
      throw new StorageError('invalid_input');
    }
  }
  if (outputOperation(input)) {
    try {
      return captureOutputOperation(input);
    } catch {
      throw new StorageError('invalid_input');
    }
  }
  if (eventOperation(input)) {
    try {
      return captureEventOperation(input);
    } catch {
      throw new StorageError('invalid_input');
    }
  }
  return checkedCommonOperation(input, runtimeTtlMs);
}
function checkedCommonOperation(input: Operation, runtimeTtlMs: number): Operation {
  const operation = boundedCopy(input, operationMessageLimit(input));
  if (dispatchOperation(operation)) return captureDispatchOperation(operation);
  if (checkedExtendedOperation(operation)) return operation;
  switch (operation.kind) {
    case 'namespace':
      checkedNamespace(operation);
      break;
    case 'settings':
      checkedSettings(operation);
      break;
    case 'get':
      checkedKey(operation.key);
      break;
    case 'list':
      checkedList(operation.query);
      break;
    case 'runtime':
      checkedRuntime(operation.runtime, runtimeTtlMs);
      break;
    case 'close':
      break;
    default:
      throw new StorageError('invalid_input');
  }
  return operation;
}

export function suiteOperation(operation: Operation): boolean {
  const kind = dataProperty(operation, 'kind') as string;
  return ['suite', 'getSuite', 'getRevision', 'listSuites', 'listRevisions'].includes(kind);
}

/** Inspect data descriptors only: boundedCopy rejects accessors without invoking them. */
function dataProperty(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}
const fixedMessageLimits: Partial<Record<Operation['kind'], number>> = {
  loadLocalSession: 2048,
  saveLocalSession: 2048,
  loadOidcOwner: OIDC_OWNER_MESSAGE_BYTES,
  saveOidcOwner: OIDC_OWNER_MESSAGE_BYTES,
  loadAutomationToken: AUTOMATION_TOKEN_MESSAGE_BYTES,
  saveAutomationToken: AUTOMATION_TOKEN_MESSAGE_BYTES,
  settleBackendOutput: 2304,
  readBackendSettlement: 2304,
  runPin: 4096,
  clearRunSetAside: 2048,
  getNamespaceBlockers: 2048,
  getWorkspaceRetirementPreview: 1024,
};
export function operationMessageLimit(operation: Operation): number {
  if (dataProperty(operation, 'kind') === 'deleteNamespace') return 4096;
  if (retentionOperation(operation)) return 12288;
  if (exportOperation(operation)) return exportRequestLimit(operation);
  const fixed = fixedMessageLimits[dataProperty(operation, 'kind') as Operation['kind']];
  if (fixed !== undefined) return fixed;
  if (deletionOperation(operation)) return 12288;
  if (compactOperation(operation)) return 4096;
  if (outputOperation(operation)) return 79872;
  if (eventOperation(operation)) return eventRequestLimit(operation);
  if (dispatchOperation(operation)) return dispatchRequestLimit(operation);
  return authoringMessageLimit(operation);
}
function authoringMessageLimit(operation: Operation): number {
  if (hasStoppedHistoryPayload(operation)) return STOPPED_HISTORY_RPC_BYTES;
  if (dataProperty(operation, 'kind') !== 'suite') return MAX_MESSAGE_BYTES;
  const command = dataProperty(operation, 'command');
  return dataProperty(command, 'kind') === 'createSuiteRevision' ? 2097152 : MAX_MESSAGE_BYTES;
}

/** Post-run producers: delivery, event ingest, output and export custody, stopped-history finalization. */
const backgroundKinds = ['dispatchReadOffer', 'eventIngest', 'outputAdopt', 'outputReadSource'];
const interactiveKinds = [
  'getExportOriginal',
  'listExports',
  'getRunResult',
  'getRunStoppedHistory',
  'getRunEvents',
  'listRunArtifacts',
];
/**
 * One two-original allowance is shared by suites, Offers, event batches and large reads.
 * Background producer work may hold only one of the two, so it never refuses a read alone.
 */
export function largeLane(operation: Operation): 'background' | 'interactive' | undefined {
  const kind = dataProperty(operation, 'kind') as string;
  if (hasStoppedHistoryPayload(operation) || backgroundKinds.includes(kind)) return 'background';
  if (kind === 'exportOutput') {
    const method = dataProperty(dataProperty(operation, 'operation'), 'method');
    return method === 'adopt' || method === 'source' ? 'background' : undefined;
  }
  if (retentionOperation(operation) || suiteOperation(operation) || interactiveKinds.includes(kind))
    return 'interactive';
  return undefined;
}
export function largeOperation(operation: Operation): boolean {
  return largeLane(operation) !== undefined;
}
const fixedReplyLimits: Partial<Record<Operation['kind'], number>> = {
  getOrganizationOverview: ORGANIZATION_OVERVIEW_BYTES,
  deleteNamespace: 2048,
  getNamespaceBlockers: 16384,
  getWorkspaceRetirementPreview: 1024,
  historySummary: 16384,
  getWorkspaceOverview: 32768,
  getPoolUsage: 4096,
  getUnfinishedWork: 1024,
  getMetadataUpgradePath: 64,
  getRunQueue: 16384,
  settleBackendOutput: 1536,
  readBackendSettlement: 1536,
  runPin: 2048,
  clearRunSetAside: 2048,
};
export function operationReplyLimit(operation: Operation): number {
  if (retentionOperation(operation)) return retentionReplyLimit(operation);
  const fixed = fixedReplyLimits[operation.kind];
  if (fixed !== undefined) return fixed;
  if (exportOperation(operation)) return exportReplyLimit(operation);
  if (localSessionOperation(operation)) return credentialReplyLimit(operation);
  if (deletionOperation(operation)) return deletionReplyLimit(operation);
  if (absenceOperation(operation) || finalizationOperation(operation)) return 4096;
  return readReplyLimit(operation);
}
function readReplyLimit(operation: Operation): number {
  if (operation.kind === 'getRunStoppedHistory') return 2_097_152;
  if (operation.kind === 'getRunArtifact') return 4096;
  if (runEventsOperation(operation)) return 262144;
  if (['listRunArtifacts', 'getRunResult'].includes(operation.kind)) return 73728;
  return payloadReplyLimit(operation);
}
/** Variable payload owners retain their own reply budget; fixed envelopes are above. */
function payloadReplyLimit(operation: Operation): number {
  if (outputOperation(operation)) return outputReplyLimit(operation);
  if (eventOperation(operation)) return eventReplyLimit(operation);
  if (dispatchOperation(operation)) return dispatchReplyLimit(operation);
  return operation.kind === 'getRevision' ? 2_097_152 : Math.max(1_048_576, operationMessageLimit(operation));
}

/** Fixed small control/read requests never use large payload envelopes. */
function compactOperation(operation: Operation): boolean {
  return (
    ['getOrganizationOverview', 'getWorkspaceOverview', 'historySummary'].includes(
      dataProperty(operation, 'kind') as string,
    ) ||
    statusOperation(operation) ||
    artifactReadOperation(operation) ||
    runEventsOperation(operation) ||
    absenceOperation(operation) ||
    finalizationOperation(operation) ||
    executionOperation(operation) ||
    resultOperation(operation) ||
    artifactOperation(operation)
  );
}
