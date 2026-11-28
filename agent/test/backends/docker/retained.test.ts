import { describe, expect, it } from 'vitest';
import {
  inspectRetained,
  removeRetained,
  retainedRuntime,
  RetainedRuntimeError,
} from '../../../src/backends/docker/index.js';
import type { DockerReply, DockerRequest, DockerTransport } from '../../../src/backends/docker/index.js';

const facts = {
  installationId: '4A0B64E4-A730-4D05-9967-F81157DDD982',
  organizationId: '2bd156bb-29e7-4de3-8306-471d60a7eb88',
  workspaceId: '732baee2-5380-40f0-92ff-bfb6c89349f8',
  attemptId: '90ce4e39-dc0b-4d2c-9fa2-0248dc8b0775',
  generation: 1,
  intentDigest: 'a'.repeat(64),
  runtimeId: 'b'.repeat(64),
  specDigest: 'c'.repeat(64),
};
const runtime = retainedRuntime(facts);
const volume = `${runtime.name}-live`;
const operation = { deadline: Number.MAX_SAFE_INTEGER };

interface State {
  container?: Record<string, unknown>;
  volume?: Record<string, unknown>;
  replacement?: boolean;
}
function container(status = 'exited', labels: Record<string, string> = runtime.labels) {
  return {
    Id: runtime.runtimeId,
    Name: `/${runtime.name}`,
    Config: { Labels: { ...labels, 'org.opencontainers.image.source': 'x' } },
    State: { Status: status, Running: status === 'running', Paused: false, Restarting: false, Dead: false },
  };
}
function mailbox(labels: Record<string, string> = { ...runtime.labels, 'dev.beetle.purpose': 'live-mailbox' }) {
  return { Name: volume, Labels: labels };
}
function fake(state: State): DockerTransport & { calls: string[] } {
  const calls: string[] = [];
  const reply = (status: number, body: unknown = null): DockerReply => ({ ok: true, status, body });
  const present = (value: unknown) => (value ? reply(200, value) : reply(404));
  const routes: Record<string, () => DockerReply> = {
    [`GET /v1.47/containers/${runtime.runtimeId}/json`]: () => present(state.container),
    [`GET /v1.47/containers/${runtime.name}/json`]: () => present(state.replacement && { Id: 'd'.repeat(64) }),
    [`DELETE /v1.47/containers/${runtime.runtimeId}?force=false&v=false`]: () => {
      delete state.container;
      return reply(204);
    },
    [`GET /v1.47/volumes/${volume}`]: () => present(state.volume),
    [`DELETE /v1.47/volumes/${volume}?force=false`]: () => {
      delete state.volume;
      return reply(204);
    },
  };
  return {
    calls,
    async request(input: DockerRequest) {
      const call = `${input.method} ${input.path}`;
      calls.push(call);
      return routes[call]?.() ?? reply(500);
    },
  };
}
async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RetainedRuntimeError) return error.reason;
    throw error;
  }
  return 'none';
}

describe('retained runtime removal (decision 039)', () => {
  it('derives the runtime name and labels from Journal facts alone', () => {
    expect(runtime.name).toMatch(/^beetle-[a-f0-9]{64}$/u);
    expect(runtime.labels['dev.beetle.installation']).toBe(facts.installationId.toLowerCase());
    expect(runtime.labels['dev.beetle.spec']).toBe(facts.specDigest);
    expect(() => retainedRuntime({ ...facts, runtimeId: 'short' })).toThrow(RetainedRuntimeError);
  });

  it('deletes the stopped original without force, then its unused labelled mailbox', async () => {
    const transport = fake({ container: container(), volume: mailbox() });
    await removeRetained(transport, operation, runtime);
    expect(transport.calls).toContain(`DELETE /v1.47/containers/${runtime.runtimeId}?force=false&v=false`);
    expect(transport.calls).toContain(`DELETE /v1.47/volumes/${volume}?force=false`);
    expect(await inspectRetained(transport, operation, runtime)).toBe('missing');
  });

  it('is idempotent when the container and mailbox are already gone', async () => {
    const transport = fake({});
    await removeRetained(transport, operation, runtime);
    expect(transport.calls.some((call) => call.startsWith('DELETE'))).toBe(false);
  });

  it('removes an orphan mailbox once the container is absent', async () => {
    const transport = fake({ volume: mailbox() });
    await removeRetained(transport, operation, runtime);
    expect(transport.calls).toEqual(expect.arrayContaining([`DELETE /v1.47/volumes/${volume}?force=false`]));
  });

  it('refuses a running original and deletes nothing', async () => {
    const transport = fake({ container: container('running'), volume: mailbox() });
    expect(await refusal(removeRetained(transport, operation, runtime))).toBe('running');
    expect(transport.calls.some((call) => call.startsWith('DELETE'))).toBe(false);
  });

  it('refuses a container whose beetle labels differ, even with the stored ID', async () => {
    const labels = { ...runtime.labels, 'dev.beetle.spec': 'e'.repeat(64) };
    const transport = fake({ container: container('exited', labels) });
    expect(await refusal(removeRetained(transport, operation, runtime))).toBe('conflict');
  });

  it('refuses a same-name replacement when the original ID is gone', async () => {
    const transport = fake({ replacement: true });
    expect(await refusal(inspectRetained(transport, operation, runtime))).toBe('conflict');
  });

  it('refuses a mailbox volume whose labels do not match exactly', async () => {
    const labels = { ...runtime.labels, 'dev.beetle.purpose': 'live-mailbox', 'dev.beetle.extra': '1' };
    const transport = fake({ volume: mailbox(labels) });
    expect(await refusal(removeRetained(transport, operation, runtime))).toBe('conflict');
    expect(transport.calls.some((call) => call.startsWith('DELETE'))).toBe(false);
  });
});
