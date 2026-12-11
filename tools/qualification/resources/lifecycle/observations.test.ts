import actualRun from '../../../../contracts/fixtures/api/valid/run.json' with {type: 'json'};
import {describe, expect, it, vi} from 'vitest';
import type {Run, ApiClient} from '@beetle/contracts/api';
import type {Fixture} from '../../native-application/compose/fixture.js';
import {runtime, runningRuntime, stopForCustody, summaries} from './observations.js';
import {crash, exited, terminal} from './active.js';
import type {Client} from './active.js';
import {configuration, qualificationCases} from './configuration.js';
const id = 'a'.repeat(64); const image = 'sha256:' + 'b'.repeat(64);
const run = {activeAttemptId: 'attempt', budget: {cpuMillis: 1000, memoryBytes: 536870912, pids: 128}} as Run;
function fake(labels: Record<string, string>, ids = id) {
  const row = {Id: id, Image: image, Config: {Labels: labels}, State: {Running: true}, RestartCount: 0,
    HostConfig: {Memory: 536870912, NanoCpus: 1000000000, PidsLimit: 128}};
  const docker = {run: vi.fn(() => ids), json: vi.fn<(...args: unknown[]) => unknown>(() => [row])};
  const f = {docker, project: 'owned', compose: vi.fn(() => id), imageIds: {engine: image, backend: image, agent: image}} as unknown as Fixture;
  return {f, docker, row};
}
describe('active recovery fault authority', () => {
  const labels = {'dev.beetle.attempt': 'attempt', 'dev.beetle.installation': 'installation', 'dev.beetle.generation': '1'};
  const scoped = {...run, id: 'run', scope: {organizationId: 'org', workspaceId: 'ws'}} as Run;
  const client = (state: Run) => ({installation: {id: 'installation'},
    api: {getRun: async () => ({ok: true, value: state})}} as unknown as Client);
  it('captures the original when it exits, before settlement can reap it', async () => {
    const {f, docker, row} = fake(labels);
    docker.json.mockReturnValueOnce([row]).mockReturnValueOnce([{...row, State: {Running: false, OOMKilled: false}}]);
    const closed = await exited(f, client(scoped), scoped, id);
    expect(closed.state.Running).toBe(false);
    expect(docker.json).toHaveBeenCalledTimes(2);
  });
  it('refuses an original that disappears before its exit is observed', async () => {
    const {f, docker} = fake(labels);
    docker.run.mockReturnValue('');
    await expect(exited(f, client(scoped), scoped, id)).rejects.toThrow('Original removed before its exit was observed');
  });
  it('refuses an exited original that was OOM-killed', async () => {
    const {f, docker, row} = fake(labels);
    docker.json.mockReturnValue([{...row, State: {Running: false, OOMKilled: true}}]);
    await expect(exited(f, client(scoped), scoped, id)).rejects.toThrow(/OOMKilled|true/);
  });
  it('keeps cancellation in a fresh explicit profile without raising retained-output quotas', () => {
    expect(qualificationCases('crashes')).toEqual(['backend', 'agent']);
    expect(qualificationCases('cancel')).toEqual(['cancel']);
    expect(() => qualificationCases('all')).toThrow();
  });
  it('validates the finite synthetic fixture against the real schema before Docker effects', async () => {
    const config = await configuration();
    expect(config.target).toBe('http://target:8080');
  });
  it('binds exactly one original to attempt, installation and generation', () => {
    const {f} = fake({'dev.beetle.attempt': 'attempt', 'dev.beetle.installation': 'installation', 'dev.beetle.generation': '1'});
    expect(runtime(f, run, 'installation').id).toBe(id);
  });
  it('holds the original to the caps stored on its run, not to a fixed size', () => {
    const labels = {'dev.beetle.attempt': 'attempt', 'dev.beetle.installation': 'installation', 'dev.beetle.generation': '1'};
    const sized = {...run, budget: {...run.budget, cpuMillis: 1500, memoryBytes: 3221225472}} as Run;
    const {f, row} = fake(labels);
    expect(() => runtime(f, sized, 'installation')).toThrow();
    Object.assign(row.HostConfig, {Memory: 3221225472, NanoCpus: 1500000000});
    expect(runtime(f, sized, 'installation').id).toBe(id);
  });
  it('rejects ambiguous originals or foreign installation/generation', () => {
    const labels = {'dev.beetle.attempt': 'attempt', 'dev.beetle.installation': 'installation', 'dev.beetle.generation': '1'};
    for (const f of [fake(labels, id + '\n' + 'c'.repeat(64)).f,
      fake({...labels, 'dev.beetle.installation': 'foreign'}).f, fake({...labels, 'dev.beetle.generation': '2'}).f]) expect(() => runtime(f, run, 'installation')).toThrow();
  });
  it('rejects completed work during fault dispatch preparation', async () => {
    const {f, docker, row} = fake({'com.docker.compose.project': 'owned', 'com.docker.compose.service': 'backend'});
    docker.json.mockReturnValueOnce([row]).mockReturnValueOnce({ready: 1, work: 40, unexpected: 0});
    await expect(crash(f, {} as Client, 'backend', 0, () => undefined)).rejects.toThrow('Work completed before acknowledged crash');
    expect(docker.run).toHaveBeenCalledExactlyOnceWith(['kill', '--signal', 'KILL', id]);
  });
  it('explicitly restarts only the same inspected service after acknowledged SIGKILL', async () => {
    const {f, docker, row} = fake({'com.docker.compose.project': 'owned', 'com.docker.compose.service': 'backend'});
    docker.json.mockReturnValueOnce([{...row, State: {Running: true, StartedAt: 'before'}}])
      .mockReturnValueOnce({ready: 1, work: 8, unexpected: 0})
      .mockReturnValueOnce([{...row, State: {Running: false, ExitCode: 137, OOMKilled: false}}])
      .mockReturnValueOnce([{...row, State: {Running: true, StartedAt: 'after'}}])
      .mockReturnValueOnce({ready: 1, work: 10, unexpected: 0});
    const session = {synthetic: true};
    const client = {session, api: {getBrowserSession: async () => ({ok: true, value: session})}} as unknown as Client;
    expect(await crash(f, client, 'backend', 0, () => undefined)).toMatchObject({restart: 'explicit-same-service', progressAtAcknowledgedKill: 8});
    expect(docker.run.mock.calls).toEqual([[['kill', '--signal', 'KILL', id]], [['start', id]]]);
  });
  it('rejects work completed before recovered service readiness', async () => {
    const {f, docker, row} = fake({'com.docker.compose.project': 'owned', 'com.docker.compose.service': 'backend'});
    docker.json.mockReturnValueOnce([{...row, State: {Running: true, StartedAt: 'before'}}])
      .mockReturnValueOnce({ready: 1, work: 8, unexpected: 0})
      .mockReturnValueOnce([{...row, State: {Running: false, ExitCode: 137, OOMKilled: false}}])
      .mockReturnValueOnce([{...row, State: {Running: true, StartedAt: 'after'}}])
      .mockReturnValueOnce({ready: 1, work: 40, unexpected: 0});
    const session = {synthetic: true};
    const client = {session, api: {getBrowserSession: async () => ({ok: true, value: session})}} as unknown as Client;
    const observe = vi.fn();
    await expect(crash(f, client, 'backend', 0, observe)).rejects.toThrow('Original finished or reset before recovered service was ready');
    expect(observe).toHaveBeenLastCalledWith({elapsedMs: expect.any(Number), progressAtAcknowledgedKill: 8, status: 200, ready: true, workAtReadiness: 40});
  });
  it('refuses custody reads while the verified serving backend is still running', () => {
    const {f, docker, row} = fake({'com.docker.compose.project': 'owned', 'com.docker.compose.service': 'backend'});
    expect(() => stopForCustody(f)).toThrow(); expect(docker.run).not.toHaveBeenCalled();
    row.State.Running = false; expect(() => stopForCustody(f)).not.toThrow();
    expect(docker.run).not.toHaveBeenCalled();
  });
  it('never sends a fault to a foreign Compose service or image', async () => {
    for (const labels of [{'com.docker.compose.project': 'foreign', 'com.docker.compose.service': 'backend'},
      {'com.docker.compose.project': 'owned', 'com.docker.compose.service': 'agent'}]) {
      const {f, docker} = fake(labels);
      await expect(crash(f, {} as Client, 'backend', 0, () => undefined)).rejects.toThrow();
      expect(docker.run).not.toHaveBeenCalled();
    }
    const {f, docker, row} = fake({'com.docker.compose.project': 'owned', 'com.docker.compose.service': 'backend'});
    row.Image = 'sha256:' + 'd'.repeat(64);
    await expect(crash(f, {} as Client, 'backend', 0, () => undefined)).rejects.toThrow(); expect(docker.run).not.toHaveBeenCalled();
  });
});

it('retains actual unknown-resource evidence before the positive-sample oracle refuses qualification', async () => {
  const payload = {source: 'docker-stats', scope: 'container', samples: 0, missedSamples: 20, reason: 'unavailable',
    cpuMillis: null, peakMemoryBytes: null, peakPids: null, outputBytes: null, enforcedControls: ['cpu', 'memory', 'pids'], lastSampleAt: null};
  const api = {listRunEvents: async () => ({ok: true, value: {generation: 1, blockedReason: null, nextCursor: null,
    items: [{kind: 'resource.summary', payload}]}})} as unknown as ApiClient;
  let captured: unknown;
  await expect(summaries(api, actualRun as Run, rows => {captured = rows;})).rejects.toThrow();
  expect(captured).toEqual([payload]);
});

it('waits boundedly for resource summaries after a terminal Run, then refuses when none arrive', async () => {
  const payload = {source: 'docker-stats', scope: 'container', samples: 3, missedSamples: 0, reason: null,
    cpuMillis: 10, peakMemoryBytes: 1, peakPids: 1, outputBytes: null, enforcedControls: ['cpu'], lastSampleAt: null};
  const page = (items: unknown[]) => ({ok: true, value: {generation: 1, blockedReason: null, nextCursor: null, items}});
  const listRunEvents = vi.fn().mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([]))
    .mockResolvedValue(page([{kind: 'resource.summary', payload}]));
  const rows = await summaries({listRunEvents} as unknown as ApiClient, actualRun as Run, undefined, {timeoutMs: 1000, intervalMs: 1});
  expect(rows).toEqual([payload]); expect(listRunEvents).toHaveBeenCalledTimes(3);
  const never = {listRunEvents: vi.fn().mockResolvedValue(page([]))} as unknown as ApiClient;
  await expect(summaries(never, actualRun as Run, undefined, {timeoutMs: 20, intervalMs: 1})).rejects.toThrow('No resource summary');
});

it('waits for physical creation/start but never relaxes original identity or control checks', () => {
 const labels = {'dev.beetle.attempt': 'attempt', 'dev.beetle.installation': 'installation', 'dev.beetle.generation': '1'};
 const absent = fake(labels, ''); expect(runningRuntime(absent.f, run, 'installation')).toBeNull(); expect(absent.docker.json).not.toHaveBeenCalled();
 expect(() => runtime(absent.f, run, 'installation')).toThrow();
 const stopped = fake(labels); stopped.row.State.Running = false; expect(runningRuntime(stopped.f, run, 'installation')).toBeNull();
 stopped.row.State.Running = true; expect(runningRuntime(stopped.f, run, 'installation')!.id).toBe(id);
 stopped.row.HostConfig.Memory = 1; expect(() => runningRuntime(stopped.f, run, 'installation')).toThrow();
 expect(() => runningRuntime(fake({...labels, 'dev.beetle.generation': '2'}).f, run, 'installation')).toThrow();
 expect(() => runningRuntime(fake(labels, id + '\n' + id).f, run, 'installation')).toThrow();
});
describe('settled cancellation', () => {
  const cancelled = {...actualRun, state: 'cancelled', outcome: 'inconclusive'} as unknown as Run;
  const client = (result: unknown) => ({api: {
    getRun: async () => ({ok: true, value: cancelled}),
    getRunResult: async () => ({ok: true, value: {result}}),
  }}) as unknown as Client;
  it('accepts no result or a sealed inconclusive one, and nothing else', async () => {
    await expect(terminal(client(null), cancelled, true)).resolves.toBe(cancelled);
    await expect(terminal(client({outcome: 'inconclusive'}), cancelled, true)).resolves.toBe(cancelled);
    await expect(terminal(client({outcome: 'passed'}), cancelled, true)).rejects.toThrow();
  });
});
