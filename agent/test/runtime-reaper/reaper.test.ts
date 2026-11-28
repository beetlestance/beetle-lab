import { describe, expect, it, vi } from 'vitest';
import { RuntimeReaper } from '../../src/runtime-reaper/index.js';
import type { RuntimeReaperOptions } from '../../src/runtime-reaper/index.js';
import { retainedRuntime } from '../../src/backends/docker/index.js';
import type { DockerReply, DockerRequest, DockerTransport } from '../../src/backends/docker/index.js';
import * as retained from '../../src/backends/docker/retained.js';

const installationId = '4a0b64e4-a730-4d05-9967-f81157ddd982';
const key = {
  organizationId: '2bd156bb-29e7-4de3-8306-471d60a7eb88',
  workspaceId: '732baee2-5380-40f0-92ff-bfb6c89349f8',
  attemptId: '90ce4e39-dc0b-4d2c-9fa2-0248dc8b0775',
  generation: 1 as const,
};
const intentDigest = 'a'.repeat(64);
const runtimeId = 'b'.repeat(64);
const specDigest = 'c'.repeat(64);
const runtime = retainedRuntime({ ...key, installationId, intentDigest, runtimeId, specDigest });

function transport(): DockerTransport & { deletes: string[] } {
  let present = true;
  const deletes: string[] = [];
  const reply = (status: number, body: unknown = null): DockerReply => ({ ok: true, status, body });
  return {
    deletes,
    async request(input: DockerRequest) {
      if (input.path.startsWith('/v1.47/containers/json')) return reply(200, [{ Id: runtimeId, Labels: runtime.labels }]);
      if (input.path.startsWith('/v1.47/volumes?')) return reply(200, { Volumes: [] });
      if (input.method === 'GET' && input.path === `/v1.47/containers/${runtimeId}/json`)
        return present
          ? reply(200, {
              Id: runtimeId,
              Name: `/${runtime.name}`,
              Config: { Labels: runtime.labels },
              State: { Status: 'exited', Running: false, Paused: false, Restarting: false, Dead: false },
            })
          : reply(404);
      if (input.method === 'DELETE') {
        deletes.push(input.path);
        present = false;
        return reply(204);
      }
      return reply(404);
    },
  };
}
function journal(overrides: { disposition?: string; status?: string; delivery?: unknown } = {}) {
  return {
    get: vi.fn(async () => ({
      intentDigest,
      admission: { state: 'released', disposition: overrides.disposition ?? 'settled' },
    })),
    admission: vi.fn(async () => ({ status: overrides.status ?? 'released', runtimeId, specDigest })),
    readOutputDelivery: vi.fn(async () => ('delivery' in overrides ? overrides.delivery : { closed: true })),
    readOutputAbsence: vi.fn(async () => null),
    retirements: {},
  } as unknown as RuntimeReaperOptions['journal'];
}
function reaper(options: Partial<RuntimeReaperOptions> & { transport: DockerTransport }) {
  vi.spyOn(retained, 'qualifyRetainedDaemon').mockResolvedValue();
  return new RuntimeReaper({
    journal: journal(),
    installationId,
    daemonId: () => 'daemon',
    idle: () => true,
    ...options,
  });
}

describe('runtime reaper (decision 039)', () => {
  it('removes a released, settled and delivered attempt container', async () => {
    const docker = transport();
    const result = await reaper({ transport: docker }).tick();
    expect(result).toEqual({ removed: 1, refused: 0 });
    expect(docker.deletes).toEqual([`/v1.47/containers/${runtimeId}?force=false&v=false`]);
  });

  it('keeps the container while delivery is still open', async () => {
    const docker = transport();
    await reaper({ transport: docker, journal: journal({ delivery: null }) }).tick();
    expect(docker.deletes).toEqual([]);
  });

  it('keeps a never-started or still charged attempt', async () => {
    for (const overrides of [{ disposition: 'never_started' }, { status: 'charged' }]) {
      const docker = transport();
      await reaper({ transport: docker, journal: journal(overrides) }).tick();
      expect(docker.deletes).toEqual([]);
    }
  });

  it('keeps an attempt a supervisor actor still owns', async () => {
    const docker = transport();
    await reaper({ transport: docker, idle: () => false }).tick();
    expect(docker.deletes).toEqual([]);
  });
});
