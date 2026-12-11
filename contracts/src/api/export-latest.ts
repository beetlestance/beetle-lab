import { REVISION_SCRIPT_INLINE_BYTES } from './limits.js';
import type { ExportJob, LatestRevisionExport, RevisionScript, WorkspaceScope } from './generated/types.js';

const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const scopeMatches = (left: WorkspaceScope, right: WorkspaceScope) =>
  same(left.organizationId, right.organizationId) && same(left.workspaceId, right.workspaceId);

/** Schema validation precedes this exact route/revision and nested-job ownership check. */
export function latestRevisionExportMatches(
  value: LatestRevisionExport,
  scope: WorkspaceScope,
  revisionId: string,
): boolean {
  return (
    scopeMatches(value.scope, scope) &&
    same(value.revisionId, revisionId) &&
    (value.job === null ||
      (scopeMatches(value.job.scope, scope) &&
        same(value.job.revisionId, revisionId) &&
        exportJobStateMatches(value.job)))
  );
}

/** Optional fields only exist alongside the state that produces them. */
function optionalFieldsMatch(job: ExportJob): boolean {
  return (job.madeAt == null || job.state === 'ready') && (job.cancelledBy === undefined || job.cancellationRequested);
}

export function exportJobStateMatches(job: ExportJob): boolean {
  if (!optionalFieldsMatch(job)) return false;
  if (job.state === 'ready') return job.artifact !== null && job.reason === null;
  if (job.state === 'cancelled') return job.cancellationRequested && job.reason === 'cancelled';
  if (job.state === 'failed' || job.state === 'unknown') return job.reason !== null;
  return job.artifact === null;
}

/** Exact route scope/revision; inline text must be the whole published artifact (null means not inline). */
export function revisionScriptMatches(value: RevisionScript, scope: WorkspaceScope, revisionId: string): boolean {
  const source = value.source;
  return (
    scopeMatches(value.scope, scope) &&
    same(value.revisionId, revisionId) &&
    (source?.script == null ||
      (source.artifact.bytes <= REVISION_SCRIPT_INLINE_BYTES &&
        new TextEncoder().encode(source.script).byteLength === source.artifact.bytes))
  );
}
