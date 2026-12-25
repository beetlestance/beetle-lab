import type { DeletionReceipt, Folder, Organization, Suite, SuiteRevision, Workspace } from '@beetle/contracts/api';
import type { InputCommand, InputReceipt, InputRecord } from '../../../../ports/inputs.js';
import type { NamespaceCommand } from '../../../../ports/namespaces.js';
import type { SuiteCommand } from '../../../../ports/suites.js';
import { sameScope, sameUuid } from '../../../../domain/namespaces/index.js';
import { storedApi, storedRequire } from './api.js';

/** CREATE replays keep their original allocation; PATCH replays must name the routed entity. */
function routed(command: { readonly kind: string; readonly id: string }, id: string): boolean {
  return command.kind.startsWith('create') || sameUuid(command.id, id);
}

export function storedNamespace(command: NamespaceCommand, input: unknown): Organization | Workspace | Folder {
  const entity =
    command.kind === 'createOrganization' || command.kind === 'patchOrganization'
      ? storedApi('Organization', input)
      : command.kind === 'createWorkspace' || command.kind === 'patchWorkspace'
        ? storedApi('Workspace', input)
        : storedApi('Folder', input);
  storedRequire(sameScope(entity.scope, command.request.scope) && routed(command, entity.id));
  return entity;
}

export function storedSuite(command: SuiteCommand, input: unknown): Suite | SuiteRevision | DeletionReceipt {
  if (command.kind === 'deleteSuite') {
    const receipt = storedApi('DeletionReceipt', input);
    storedRequire(
      sameScope(receipt.scope, command.request.scope) &&
        sameUuid(receipt.id, command.id) &&
        sameUuid(receipt.requestId, command.request.requestId),
    );
    return receipt;
  }
  if (command.kind === 'createSuiteRevision') {
    const revision = storedApi('SuiteRevision', input);
    storedRequire(sameScope(revision.scope, command.request.scope) && sameUuid(revision.suiteId, command.suiteId));
    return revision;
  }
  const suite = storedApi('Suite', input);
  storedRequire(sameScope(suite.scope, command.request.scope) && routed(command, suite.id));
  return suite;
}

export function storedInput(command: InputCommand, input: unknown): InputRecord | InputReceipt {
  if (command.kind === 'sealInput' || command.kind === 'deleteInput') {
    const receipt = storedApi('InputReceipt', input);
    storedRequire(
      sameScope(receipt.scope, command.request.scope) &&
        sameUuid(receipt.id, command.id) &&
        sameUuid(receipt.requestId, command.request.requestId) &&
        receipt.operation === (command.kind === 'sealInput' ? 'seal' : 'delete'),
    );
    return receipt;
  }
  const record = storedApi('InputRecord', input);
  storedRequire(sameScope(record.scope, command.request.scope) && routed(command, record.id));
  return record;
}
