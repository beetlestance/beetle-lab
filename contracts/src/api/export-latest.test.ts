import { expect, it } from 'vitest';
import { createApiClient, latestRevisionExportMatches, revisionScriptMatches, validateApi } from './index.js';
import type { LatestRevisionExport, RevisionScript } from './index.js';
import scriptFixture from '../../fixtures/api/valid/revision-script.json' with { type: 'json' };
import jobFixture from '../../fixtures/api/valid/export-job.json' with { type: 'json' };
const checked = validateApi('ExportJob', jobFixture);
if (!checked.ok) throw new Error('Invalid export fixture');
const job = { ...checked.value, state: 'queued' as const, artifact: null, reason: null };
const value: LatestRevisionExport = { scope: job.scope, revisionId: job.revisionId, job };
const other = '99999999-9999-4999-8999-999999999999';

it('binds the wrapper and nested job to the exact revision and workspace with existing state semantics', () => {
  expect(validateApi('LatestRevisionExport', value).ok).toBe(true);
  expect(latestRevisionExportMatches(value, job.scope, job.revisionId)).toBe(true);
  expect(latestRevisionExportMatches({ ...value, job: null }, job.scope, job.revisionId)).toBe(true);
  const wrongReplies: LatestRevisionExport[] = [
    { ...value, job: { ...job, madeAt: '2026-11-12T00:00:00.000Z' } },
    { ...value, revisionId: other },
    { ...value, scope: { ...job.scope, workspaceId: other } },
    { ...value, job: { ...job, revisionId: other } },
    { ...value, job: { ...job, scope: { ...job.scope, workspaceId: other } } },
    { ...value, job: { ...job, state: 'cancelled' as const, reason: 'cancelled', cancellationRequested: false } },
    { ...value, job: { ...job, cancellationRequested: false, cancelledBy: 'user' as const } },
  ];
  for (const wrong of wrongReplies) expect(latestRevisionExportMatches(wrong, job.scope, job.revisionId)).toBe(false);
  expect(
    latestRevisionExportMatches(
      { ...value, job: { ...job, state: 'failed', reason: 'execution_lost' } },
      job.scope,
      job.revisionId,
    ),
  ).toBe(true);
});

it('validates ownership through the generated HTTP client and emits no unrelated page query', async () => {
  let reply = value;
  let requested = '';
  const client = createApiClient({
    baseUrl: 'http://synthetic.invalid',
    fetch: async (input) => {
      requested = String(input);
      return Response.json(reply);
    },
  });
  const params = {
    organizationId: job.scope.organizationId,
    workspaceId: job.scope.workspaceId,
    revisionId: job.revisionId,
  };
  expect((await client.getLatestRevisionExport({ params })).ok).toBe(true);
  expect(requested).toBe(
    `http://synthetic.invalid/api/v2/organizations/${params.organizationId}/workspaces/${params.workspaceId}/revisions/${params.revisionId}/exports/latest`,
  );
  reply = { ...value, job: { ...job, revisionId: other } };
  expect((await client.getLatestRevisionExport({ params })).ok).toBe(false);
});

it('binds a revision script read to its route and to the whole published byte count', () => {
  const script = scriptFixture as RevisionScript;
  const { scope, revisionId } = script;
  expect(validateApi('RevisionScript', script).ok).toBe(true);
  expect(revisionScriptMatches(script, scope, revisionId)).toBe(true);
  expect(revisionScriptMatches({ ...script, source: null }, scope, revisionId)).toBe(true);
  expect(revisionScriptMatches({ ...script, source: { ...script.source!, script: null } }, scope, revisionId)).toBe(true);
  expect(revisionScriptMatches(script, scope, other)).toBe(false);
  expect(revisionScriptMatches(script, { ...scope, workspaceId: other }, revisionId)).toBe(false);
  const truncated = { ...script.source!, script: script.source!.script!.slice(1) };
  expect(revisionScriptMatches({ ...script, source: truncated }, scope, revisionId)).toBe(false);
  expect(
    latestRevisionExportMatches(
      { ...value, job: { ...job, state: 'cancelled', reason: 'cancelled', cancellationRequested: true, cancelledBy: 'system' } },
      job.scope,
      job.revisionId,
    ),
  ).toBe(true);
});
