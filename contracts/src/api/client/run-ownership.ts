import { runListPageMatches } from '../run-list-page.js';
import type { RunListQuery } from '../generated/types.js';
import type { ApiOperation } from '../generated/operations.js';
import type { CreateRunRequest, Run, RunPage, RunPinReceipt, RunResultSnapshot } from '../generated/types.js';
import type { RunSetAsideClearance, RunSetAsideClearanceRequest } from '../generated/types.js';
import type { PreparedInput } from './input.js';
import { encodeJson } from '../../json.js';

function validRun(run: Run): boolean {
  if (run.state === 'finished')
    return (
      ['passed', 'failed', 'inconclusive'].includes(run.outcome) &&
      run.validationStatus === 'passed' &&
      run.reason === null
    );
  if (run.state === 'cancelled')
    return run.outcome === 'inconclusive' && run.cancellationRequested && run.reason === 'cancelled';
  if (run.state === 'errored') return run.outcome === 'inconclusive' && run.reason !== null;
  return run.outcome === 'pending';
}
function initialNoteMatches(body: CreateRunRequest, run: Run): boolean {
  return body.note == null || (run.note === body.note.trim() && run.noteVersion === 1);
}
function initialReceipt(run: Run): boolean {
  return (
    run.version === 1 &&
    run.state === 'queued' &&
    run.validationStatus === 'pending' &&
    !run.cancellationRequested &&
    run.reason === null
  );
}
function creationMatches(input: PreparedInput, run: Run): boolean {
  const body = input.body as CreateRunRequest;
  return (
    initialNoteMatches(body, run) &&
    run.revisionId.toLowerCase() === body.revisionId.toLowerCase() &&
    run.engine.profileId === body.engineProfile &&
    run.executionPolicy.mode === body.executionPolicy.mode &&
    run.executionPolicy.preferIdle === body.executionPolicy.preferIdle &&
    initialReceipt(run)
  );
}
/** A retry reply is a new queued Run that names the route's Run as its source (decision 050). */
function retryMatches(input: PreparedInput, run: Run): boolean {
  const source = input.params.runId?.toLowerCase();
  return (
    source !== undefined &&
    run.retryOf?.toLowerCase() === source &&
    run.id.toLowerCase() !== source &&
    initialReceipt(run)
  );
}
/** Common route/scope and schema checks run before these execution-intent bindings. */
export function runOwnership(operation: ApiOperation, input: PreparedInput, value: unknown): boolean {
  if (operation.response === 'RunResultSnapshot') return resultMatches(value as RunResultSnapshot);
  if (operation.response === 'RunPage') return pageMatches(input, value as RunPage);
  if (operation.response === 'RunPinReceipt') return pinMatches(operation, input, value as RunPinReceipt);
  if (operation.response === 'RunSetAsideClearance') return clearanceMatches(input, value as RunSetAsideClearance);
  if (operation.response !== 'Run') return true;
  return runMatches(operation, input, value as Run);
}
function pageMatches(input: PreparedInput, page: RunPage): boolean {
  return (
    page.items.every(validRun) &&
    runListPageMatches(
      page,
      { kind: 'workspace', organizationId: input.params.organizationId!, workspaceId: input.params.workspaceId! },
      input.query as RunListQuery,
    )
  );
}
function runMatches(operation: ApiOperation, input: PreparedInput, run: Run): boolean {
  const cancellationMatches =
    operation.name !== 'cancelRun' ||
    run.cancellationRequested ||
    ['finished', 'cancelled', 'errored'].includes(run.state);
  return (
    cancellationMatches &&
    validRun(run) &&
    (operation.name !== 'createRun' || creationMatches(input, run)) &&
    (operation.name !== 'retryRun' || retryMatches(input, run))
  );
}

/** A pin receipt answers this request and states the requested pin state. */
function pinMatches(operation: ApiOperation, input: PreparedInput, receipt: RunPinReceipt): boolean {
  const requestId = (input.body as { requestId?: unknown } | undefined)?.requestId;
  return (
    typeof requestId === 'string' &&
    receipt.requestId.toLowerCase() === requestId.toLowerCase() &&
    receipt.pinned === (operation.name === 'pinRun')
  );
}
/** A clearance answers this request and names the attempt it asked to clear (decision 064). */
function clearanceMatches(input: PreparedInput, clearance: RunSetAsideClearance): boolean {
  const body = input.body as Partial<RunSetAsideClearanceRequest> | undefined;
  return (
    typeof body?.requestId === 'string' &&
    typeof body.attemptId === 'string' &&
    clearance.requestId.toLowerCase() === body.requestId.toLowerCase() &&
    clearance.attemptId.toLowerCase() === body.attemptId.toLowerCase()
  );
}
function resultMatches(value: RunResultSnapshot): boolean {
  try {
    encodeJson(value, 73728);
  } catch {
    return false;
  }
  const result = value.result;
  return (
    result === null ||
    (result.generation === 1 &&
      result.attemptId.toLowerCase() === value.activeAttemptId.toLowerCase() &&
      result.organizationId.toLowerCase() === value.scope.organizationId.toLowerCase() &&
      result.workspaceId.toLowerCase() === value.scope.workspaceId.toLowerCase())
  );
}
