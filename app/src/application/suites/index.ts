import { checkedSuiteValue, suiteSnapshot } from './query.js';
export { getSuite, getRevision, listSuites, listRevisions } from './query.js';
import { encodeJson, jsonNodeCount } from '@beetle/contracts';
import type { DeleteSuiteRequest, DeletionReceipt, Suite, SuiteRevision } from '@beetle/contracts/api';
import { SUITE_MAXIMUM_CONFIG_BYTES, SUITE_MAXIMUM_CONFIG_VALUES, validateApi } from '@beetle/contracts/api';
import { digestMutationIntent } from '../namespaces/index.js';
import type { IntentDigest } from '../namespaces/index.js';
import { immutableSnapshot, requireRule, sameScope, sameUuid, SemanticError } from '../../domain/namespaces/index.js';
import type { SuiteCommand, SuiteOperation, SuiteStore } from '../../ports/suites.js';

const tooLarge = (): SemanticError => new SemanticError('invalid_value', 'suite_too_large');

/** Anything over a size bound, the configuration's own or the whole save's, is refused by name. */
function sized(operation: SuiteOperation): SuiteOperation {
  try {
    if (operation.kind === 'createSuiteRevision') {
      const { config } = operation.request;
      encodeJson(config, SUITE_MAXIMUM_CONFIG_BYTES);
      if (jsonNodeCount(config) > SUITE_MAXIMUM_CONFIG_VALUES) throw tooLarge();
    }
    return JSON.parse(encodeJson(operation, 2097152)) as SuiteOperation;
  } catch (error) {
    if (error instanceof Error && error.message === 'request_limit') throw tooLarge();
    throw error;
  }
}

/** Bound before traversing or hashing; CREATE allocation IDs are not logical intent. */
export function prepareSuiteCommand(operation: SuiteOperation, digest: IntentDigest): SuiteCommand {
  const copy = sized(operation);
  if (copy.kind !== 'createSuiteRevision') encodeJson(copy, 65536);
  const names = {
    createSuite: 'CreateSuiteRequest',
    patchSuite: 'PatchSuiteRequest',
    deleteSuite: 'DeleteSuiteRequest',
    createSuiteRevision: 'CreateSuiteRevisionRequest',
  } as const;
  requireRule(validateApi(names[copy.kind], copy.request).ok);
  if (copy.kind === 'createSuiteRevision') requireRule(validateApi('RunTimestamp', copy.savedAt).ok);
  const route =
    copy.kind === 'patchSuite' || copy.kind === 'deleteSuite'
      ? { id: copy.id }
      : copy.kind === 'createSuiteRevision'
        ? { suiteId: copy.suiteId }
        : {};
  return immutableSnapshot({
    ...copy,
    intentDigest: digestMutationIntent({ kind: copy.kind, ...route, request: copy.request }, digest),
  });
}
/** Decision 096: the reply must be this deletion's own receipt. */
export async function deleteSuite(input: {
  id: string;
  request: DeleteSuiteRequest;
  digest: IntentDigest;
  store: SuiteStore;
}): Promise<DeletionReceipt> {
  const { id, request } = input;
  const command = prepareSuiteCommand({ kind: 'deleteSuite', id, request }, input.digest);
  const value = checkedSuiteValue('DeletionReceipt', await input.store.execute(suiteSnapshot(command)));
  requireRule(
    sameUuid(value.id, id) &&
      sameScope(value.scope, request.scope) &&
      sameUuid(value.requestId, request.requestId) &&
      value.version === request.expectedVersion + 1 &&
      value.cleanup === 'complete',
  );
  return value;
}
type SavedOperation = Exclude<SuiteOperation, { kind: 'deleteSuite' }>;
export async function mutateSuite<O extends SavedOperation>(input: {
  operation: O;
  digest: IntentDigest;
  store: SuiteStore;
}): Promise<O extends { kind: 'createSuiteRevision' } ? SuiteRevision : Suite> {
  const command = prepareSuiteCommand(input.operation, input.digest);
  const raw = await input.store.execute(suiteSnapshot(command));
  const value =
    command.kind === 'createSuiteRevision' ? checkedSuiteValue('SuiteRevision', raw) : checkedSuiteValue('Suite', raw);
  requireRule(sameScope(value.scope, command.request.scope), 'not_found');
  if (command.kind === 'patchSuite') requireRule(sameUuid(value.id, command.id), 'not_found');
  if (command.kind === 'createSuiteRevision')
    requireRule('suiteId' in value && sameUuid(value.suiteId, command.suiteId), 'not_found');
  return value as O extends { kind: 'createSuiteRevision' } ? SuiteRevision : Suite;
}
