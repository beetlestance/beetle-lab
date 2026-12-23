import type { ApiClient, Run, SuiteRevision } from '@beetle/contracts/api';
import { readResult } from '../../app/api.js';

/** Select guards fresh API replies and already-cached immutable revisions alike. */
export function verifiedRunRevision(value: SuiteRevision, run: Run): SuiteRevision {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (
    !same(value.id, run.revisionId) ||
    !same(value.suiteId, run.suiteId) ||
    value.digest !== run.revisionDigest ||
    !same(value.scope.organizationId, run.scope.organizationId) ||
    !same(value.scope.workspaceId, run.scope.workspaceId)
  )
    throw new Error('Saved revision does not match this run.');
  return value;
}

/**
 * The saved revision as this run used it. A run in an environment ran the configuration stored with it, not the
 * revision's shared one, so that replaces the revision's configuration and files.
 */
export async function readRunRevision(api: ApiClient, run: Run, signal: AbortSignal): Promise<SuiteRevision> {
  const params = { organizationId: run.scope.organizationId, workspaceId: run.scope.workspaceId };
  const revision = verifiedRunRevision(
    await readResult(api.getSuiteRevision({ params: { ...params, revisionId: run.revisionId }, signal })),
    run,
  );
  if (!run.environment) return revision;
  const used = await readResult(api.getRunConfig({ params: { ...params, runId: run.id }, signal }));
  return { ...revision, config: used.config, inputManifest: used.inputManifest };
}
