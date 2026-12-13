import { executionArtifacts } from '@beetle/contracts';
import { expect, it } from 'vitest';
import { runArtifactContentPath } from '@beetle/contracts/api';
import type { Run } from '@beetle/contracts/api';
import { published } from './fixture.js';
import { httpFixture } from './http-fixture.js';
import { storageFixture, scope } from '../storage/fixture.js';
import { rawLogDays } from '../../src/bootstrap/configuration.js';
const storage = storageFixture();
const DAY = 86_400_000;
/** Decision 046: raw k6 stderr is served only inside its age window, measured from Run.requestedAt. */
it('serves the raw k6 log inside the window, refuses it from the boundary on, and leaves other kinds alone', async () => {
  const contents = [Buffer.from('{"level":"error","msg":"dial tcp: refused"}\n'), Buffer.from('report')];
  const f = await published(contents, ['k6-native-log', 'performance-report']);
  const path = storage.path(); f.db.prepare('VACUUM INTO ?').run(path);
  const metadata = await storage.open(path);
  const key = {id: f.key.runId, scope};
  const run = await metadata.runs.getRun(key);
  const start = Date.parse(run.requestedAt);
  const state = {now: start, pinned: false, days: 90};
  const runs = {getRun: async (k: typeof key): Promise<Run> => ({...(await metadata.runs.getRun(k)), pinned: state.pinned})};
  const gate = {runs, get days() {return state.days;}, now: () => state.now};
  const http = await httpFixture(metadata.runArtifacts, f.files.store, gate);
  const params = {organizationId: scope.organizationId, workspaceId: scope.workspaceId, runId: f.key.runId, attemptId: f.key.attempt.attemptId};
  const [log, report] = executionArtifacts(f.envelope.manifest.result);
  const logPath = runArtifactContentPath({...params, artifactId: log!.artifactId});
  const reportPath = runArtifactContentPath({...params, artifactId: report!.artifactId});
  const expired = async () => {
    const reply = await http.request(logPath); expect(reply.status).toBe(410);
    expect(await reply.json()).toMatchObject({code: 'artifact_expired', message: 'Artifact expired', retryable: false});
  };
  try {
    state.now = start + 90 * DAY - 1;
    const inside = await http.request(logPath); expect(inside.status).toBe(200);
    expect(inside.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(Buffer.from(await inside.arrayBuffer())).toEqual(contents[0]);
    state.now = start + 90 * DAY; await expired();
    const other = await http.request(reportPath); expect(other.status).toBe(200); await other.arrayBuffer();
    // A pin keeps the log readable past the window; unpinning lets the window apply again.
    state.pinned = true; const pinned = await http.request(logPath); expect(pinned.status).toBe(200); await pinned.arrayBuffer();
    state.pinned = false; await expired();
    // The window is configurable; 0 never serves the log, even for a pinned run.
    state.days = 365; state.now = start + 364 * DAY; const longer = await http.request(logPath); expect(longer.status).toBe(200); await longer.arrayBuffer();
    state.days = 0; state.pinned = true; state.now = start; await expired();
  } finally {await http.close(); await storage.close(metadata); await f.files.dispose();}
});
it('never serves the raw log when the route has no age gate configured', async () => {
  const f = await published([Buffer.from('raw')], ['k6-native-log']);
  const path = storage.path(); f.db.prepare('VACUUM INTO ?').run(path);
  const metadata = await storage.open(path); const http = await httpFixture(metadata.runArtifacts, f.files.store);
  const params = {organizationId: scope.organizationId, workspaceId: scope.workspaceId, runId: f.key.runId, attemptId: f.key.attempt.attemptId};
  try {
    const reply = await http.request(runArtifactContentPath({...params, artifactId: executionArtifacts(f.envelope.manifest.result)[0]!.artifactId}));
    expect(reply.status).toBe(410);
  } finally {await http.close(); await storage.close(metadata); await f.files.dispose();}
});
it('reads BEETLE_K6_RAW_LOG_DAYS as a startup setting and refuses invalid values', () => {
  expect(rawLogDays(undefined)).toBe(90); expect(rawLogDays('0')).toBe(0); expect(rawLogDays('30')).toBe(30);
  for (const value of ['', 'off', '-1', '365001', '1e3']) expect(() => rawLogDays(value)).toThrow('Backend startup failed');
});
