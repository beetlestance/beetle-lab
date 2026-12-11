import { expect, it } from 'vitest';
import run from '../../../contracts/fixtures/api/valid/run.json' with { type: 'json' };
import job from '../../../contracts/fixtures/api/valid/export-job.json' with { type: 'json' };
import { captureStoredReply } from '../../src/adapters/outbound/sqlite/receipt-replay/index.js';
import type { Mutation } from '../../src/adapters/outbound/sqlite/workspace-retirement/public.js';

const scope = run.scope as { kind: 'workspace'; organizationId: string; workspaceId: string };
const other = { ...scope, workspaceId: '00000000-0000-4000-8000-000000000009' };
const note = (id: string, target = scope) =>
  ({ kind: 'runNote', command: { kind: 'setRunNote', id, request: { scope: target } } }) as unknown as Mutation;
const cancelExport = (id: string, target = scope) =>
  ({ kind: 'exportJob', command: { kind: 'cancelExport', id, request: { scope: target } } }) as unknown as Mutation;
const createExport = (revisionId: string) =>
  ({
    kind: 'exportJob',
    command: { kind: 'createExport', id: run.id, request: { scope, revisionId } },
  }) as unknown as Mutation;

it('replays a stored run note only for the routed run and scope', () => {
  expect(captureStoredReply(note(run.id.toUpperCase()), structuredClone(run))).toEqual(run);
  expect(() => captureStoredReply(note('00000000-0000-4000-8000-000000000006'), run)).toThrow(/unavailable/);
  expect(() => captureStoredReply(note(run.id, other), run)).toThrow(/unavailable/);
  expect(() => captureStoredReply(note(run.id), { ...run, state: 'paused' })).toThrow(/unavailable/);
  expect(() => captureStoredReply(note(run.id), job)).toThrow(/unavailable/);
});

it('replays a stored export job only for its routed job or requested revision', () => {
  expect(captureStoredReply(cancelExport(job.id), structuredClone(job))).toEqual(job);
  expect(captureStoredReply(createExport(job.revisionId), structuredClone(job))).toEqual(job);
  expect(() => captureStoredReply(createExport('00000000-0000-4000-8000-000000000006'), job)).toThrow(/unavailable/);
  expect(() => captureStoredReply(cancelExport('00000000-0000-4000-8000-000000000006'), job)).toThrow(/unavailable/);
  expect(() => captureStoredReply(cancelExport(job.id, other), job)).toThrow(/unavailable/);
  expect(() => captureStoredReply(cancelExport(job.id), run)).toThrow(/unavailable/);
});
