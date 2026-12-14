import type { ExportJob, Run } from '@beetle/contracts/api';
import type { RetryRunCommand, RunCommand, SetRunNoteCommand } from '../../../../ports/runs.js';
import type { CancelExportCommand, CreateExportCommand } from '../../../../ports/exports.js';
import type { SettingsChange, SettingsCommand } from '../../../../ports/settings.js';
import { sameScope, sameUuid } from '../../../../domain/namespaces/index.js';
import type { Mutation } from '../workspace-retirement/public.js';
import type { Value } from '../protocol.js';
import { captureCancelRunReply } from '../run-cancellation-reply.js';
import { storedApi, storedRequire } from './api.js';
import { storedInput, storedNamespace, storedSuite } from './entities.js';

/** Replay a stored receipt only as the reply its own operation produces, bound to the
 * replayed command's scope and routed identity. Any other value is `unavailable`.
 */
export function captureStoredReply(operation: Mutation, input: unknown): Value {
  switch (operation.kind) {
    case 'run':
      return storedRun(operation.command, input);
    case 'cancelRun':
      return captureCancelRunReply(input, operation.command);
    case 'runNote':
      return storedNote(operation.command, input);
    case 'exportJob':
      return storedExport(operation.command, input);
    case 'settings':
      return storedSettings(operation.command, input) as Value;
    case 'input':
      return storedInput(operation.command, input);
    case 'suite':
      return storedSuite(operation.command, input);
    case 'namespace':
      return storedNamespace(operation.command, input);
  }
}

function storedRun(command: RunCommand | RetryRunCommand, input: unknown): Run {
  const run = storedApi('Run', input);
  storedRequire(sameScope(run.scope, command.request.scope));
  if (command.kind === 'retryRun') storedRequire(run.retryOf != null && sameUuid(run.retryOf, command.retryOf));
  else storedRequire(sameUuid(run.revisionId, command.request.revisionId));
  return run;
}

function storedNote(command: SetRunNoteCommand, input: unknown): Run {
  const run = storedApi('Run', input);
  storedRequire(sameScope(run.scope, command.request.scope) && sameUuid(run.id, command.id));
  return run;
}

function storedExport(command: CreateExportCommand | CancelExportCommand, input: unknown): ExportJob {
  const job = storedApi('ExportJob', input);
  const routed =
    command.kind === 'createExport'
      ? sameUuid(job.revisionId, command.request.revisionId)
      : sameUuid(job.id, command.id);
  storedRequire(sameScope(job.scope, command.request.scope) && routed);
  return job;
}

const SETTINGS_SCHEMAS = {
  installation: 'InstallationSettings',
  organization: 'OrganizationSettings',
  workspace: 'WorkspaceSettings',
} as const;

function storedSettings(command: SettingsCommand, input: unknown): SettingsChange {
  storedRequire(input !== null && typeof input === 'object' && !Array.isArray(input));
  const change = input as Record<string, unknown>;
  const keys = Object.keys(change);
  storedRequire(keys.length === 2 && Object.hasOwn(change, 'settings') && Object.hasOwn(change, 'admission'));
  storedRequire(change.admission === 'drain' || change.admission === 'unchanged');
  const scope = command.request.scope;
  const settings = storedApi(SETTINGS_SCHEMAS[scope.kind], change.settings);
  storedRequire(sameScope(settings.scope, scope) && sameUuid(settings.id, command.id));
  return { settings, admission: change.admission as SettingsChange['admission'] };
}
