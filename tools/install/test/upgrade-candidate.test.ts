import { expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { agentSpec, backendSpec, composeCandidate, probe } from '../upgrade/candidate.js';
import type { ComposeCandidate } from '../upgrade/candidate.js';
import type { DockerReply, DockerRequest } from '../../../agent/src/backends/docker/index.js';

const operationId = '00000000-0000-4000-8000-0000000000c1';
const selfId = 'f'.repeat(64);
const shared = { volume: 'beetle-lab-data', socket: '/run/user/docker.sock', self: selfId };
function input(docker: ComposeCandidate['docker']): ComposeCandidate {
  return {
    docker,
    signal: new AbortController().signal,
    deadline: performance.now() + 30_000,
    home: '/srv/beetle',
    root: '/srv/beetle/data',
    externalOrigin: 'http://127.0.0.1:4567',
    access: 'local',
    backendImage: 'beetle-lab-backend:2.1.0',
    agentImage: 'sha256:' + 'd'.repeat(64),
    agentContainer: 'beetle-lab-agent',
    agentPort: 4312,
    token: 't'.repeat(43),
    operationId,
    self: 'f'.repeat(12),
  };
}

it('mirrors the Compose agent and backend services inside the setup network namespace', () => {
  const unused = { request: async (): Promise<DockerReply> => ({ ok: true, status: 500, body: null }) };
  const agent = agentSpec(input(unused), shared);
  expect(agent).toMatchObject({
    Image: 'sha256:' + 'd'.repeat(64),
    User: '0:0',
    Entrypoint: ['node', '/beetle/agent/container.js'],
    Env: ['BEETLE_AGENT_CONFIG_FILE=/srv/beetle/data/config/agent.json'],
    Labels: { 'dev.beetle.upgrade-check': operationId },
    HostConfig: {
      Init: false,
      CapDrop: ['ALL'],
      CapAdd: ['CAP_SETGID', 'CAP_SETUID'],
      SecurityOpt: ['no-new-privileges:true'],
      ReadonlyRootfs: true,
      NetworkMode: `container:${selfId}`,
    },
  });
  const mounts = (agent.HostConfig as { Mounts: { Target: string; ReadOnly: boolean; VolumeOptions?: unknown }[] })
    .Mounts;
  expect(mounts.map((mount) => [mount.Target, mount.ReadOnly, mount.VolumeOptions])).toEqual([
    ['/srv/beetle/data/config', true, { NoCopy: true, Subpath: 'data/config' }],
    ['/var/run/docker.sock', true, undefined],
    ['/srv/beetle/data/agent/journal', false, { NoCopy: true, Subpath: 'data/agent/journal' }],
    ['/srv/beetle/data/agent/staging', false, { NoCopy: true, Subpath: 'data/agent/staging' }],
    ['/srv/beetle/data/backend/inputs/published', true, { NoCopy: true, Subpath: 'data/backend/inputs/published' }],
  ]);
  const backend = backendSpec(input(unused), shared);
  expect(backend).toMatchObject({ Image: 'beetle-lab-backend:2.1.0', User: '1000:1000', HostConfig: { Init: true } });
  expect(backend.Env).toContain('BEETLE_LISTEN_HOST=127.0.0.1');
  expect(backend.Env).toContain('BEETLE_DATA_DIR=/srv/beetle/data/backend');
  expect((backend.Env as string[]).some((entry) => entry.startsWith('BEETLE_S3_'))).toBe(false);
});

it('starts the candidate backend with the store environment of an S3-bound installation (decision 044)', () => {
  const unused = { request: async (): Promise<DockerReply> => ({ ok: true, status: 500, body: null }) };
  const storeEnvironment = ['BEETLE_S3_BUCKET=beetle', 'AWS_ACCESS_KEY_ID=AKIDTEST'];
  const backend = backendSpec({ ...input(unused), storeEnvironment }, shared);
  expect((backend.Env as string[]).slice(-2)).toEqual(storeEnvironment);
  // It shares the setup container's namespace, and so its `stores` network; the agent gets none of it.
  expect(backend.HostConfig).toMatchObject({ NetworkMode: `container:${selfId}` });
  expect(agentSpec({ ...input(unused), storeEnvironment }, shared).Env).toEqual([
    'BEETLE_AGENT_CONFIG_FILE=/srv/beetle/data/config/agent.json',
  ]);
});

/** A daemon that knows the setup container and records every container change. */
function daemon(existing: Record<string, { running: boolean; label?: string }> = {}) {
  const calls: string[] = [];
  const containers = new Map(Object.entries(existing));
  const reply = (status: number, body: unknown = null): DockerReply => ({ ok: true, status, body });
  const docker = {
    async request(request: DockerRequest): Promise<DockerReply> {
      const path = request.path.replace('/v1.47/containers/', '');
      calls.push(`${request.method} ${path}`);
      if (path === `${'f'.repeat(12)}/json`)
        return reply(200, {
          Id: selfId,
          Mounts: [
            { Type: 'volume', Name: 'beetle-lab-data', Destination: '/srv/beetle' },
            { Type: 'bind', Source: '/run/user/docker.sock', Destination: '/var/run/docker.sock' },
          ],
        });
      const [name, action] = path.split(/[/?]/u);
      if (name === 'create') {
        containers.set(decodeURIComponent(path.split('name=')[1]!), { running: false, label: operationId });
        return reply(201, { Id: 'x' });
      }
      const container = containers.get(decodeURIComponent(name!));
      if (!container) return reply(404);
      if (action === 'json')
        return reply(200, {
          State: { Running: container.running },
          Config: { Labels: container.label ? { 'dev.beetle.upgrade-check': container.label } : {} },
        });
      if (action === 'start') container.running = true;
      if (action === 'stop') container.running = false;
      if (request.method === 'DELETE') containers.delete(decodeURIComponent(name!));
      return reply(204);
    },
  };
  return { docker, calls, containers };
}

it('removes leftovers, starts both services and removes them again on stop', async () => {
  const d = daemon({
    'beetle-lab-agent': { running: false },
    'beetle-lab-upgrade-check': { running: true, label: 'x' },
  });
  const running = await composeCandidate(input(d.docker)).start();
  expect([...d.containers.entries()]).toEqual([
    ['beetle-lab-agent', { running: true, label: operationId }],
    ['beetle-lab-upgrade-check', { running: true, label: operationId }],
  ]);
  const round = await running.probe();
  expect(round).toMatchObject({ backendRunning: true, agentRunning: true });
  await running.stop();
  expect(d.containers.size).toBe(0);
  expect(d.calls.filter((call) => call.startsWith('POST create'))).toEqual([
    'POST create?name=beetle-lab-agent',
    'POST create?name=beetle-lab-upgrade-check',
  ]);
});

it('never takes over a running container it did not start', async () => {
  const d = daemon({ 'beetle-lab-agent': { running: true } });
  await expect(composeCandidate(input(d.docker)).start()).rejects.toMatchObject({ code: 'upgrade_blocked' });
  expect(d.calls.some((call) => call.startsWith('POST create'))).toBe(false);
});

it('probes with a bound, authenticated loopback request and treats silence as no answer', async () => {
  const seen: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    seen.push(request.headers.authorization);
    response.writeHead(request.url === '/broken' ? 500 : 200, { 'content-type': 'application/json' });
    response.end(request.url === '/broken' ? 'not json' : '{"status":"ok"}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    expect(await probe(port, '/healthz', 'secret')).toEqual({ status: 200, body: { status: 'ok' } });
    expect(await probe(port, '/broken')).toEqual({ status: 500, body: null });
    expect(seen).toEqual(['Bearer secret', undefined]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const port = (closed.address() as AddressInfo).port;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  expect(await probe(port, '/healthz')).toBeNull();
});

it('mounts the metadata database secret files into the candidate backend only, read-only (plan P7)', async () => {
  const created: Record<string, { HostConfig: { Mounts: Record<string, unknown>[] } }> = {};
  const mounts = [
    { Type: 'volume', Name: 'beetle-lab-data', Destination: '/srv/beetle' },
    { Type: 'bind', Source: '/run/user/docker.sock', Destination: '/var/run/docker.sock' },
    { Type: 'bind', Source: '/etc/beetle/db', Destination: '/run/secrets/db' },
    { Type: 'volume', Name: 'beetle-ca', Destination: '/run/ca' },
  ];
  const docker = {
    async request(request: DockerRequest): Promise<DockerReply> {
      const path = request.path.replace('/v1.47/containers/', '');
      if (path === `${'f'.repeat(12)}/json`) return { ok: true, status: 200, body: { Id: selfId, Mounts: mounts } };
      if (path.startsWith('create?name=')) {
        created[decodeURIComponent(path.split('name=')[1]!)] = request.body as never;
        return { ok: true, status: 201, body: { Id: 'x' } };
      }
      return { ok: true, status: path.endsWith('/json') ? 404 : 204, body: null };
    },
  };
  const storeEnvironment = [
    'BEETLE_DATABASE_URL=postgres://beetle@db.example.invalid/lab',
    'BEETLE_DATABASE_PASSWORD_FILE=/run/secrets/db/password',
    'BEETLE_DATABASE_CA_FILE=/run/ca/root.pem',
  ];
  await composeCandidate({ ...input(docker), storeEnvironment }).start();
  const backend = created['beetle-lab-upgrade-check']!.HostConfig.Mounts.slice(2);
  expect(backend).toEqual([
    { Type: 'bind', Source: '/etc/beetle/db', Target: '/run/secrets/db', ReadOnly: true },
    { Type: 'volume', Source: 'beetle-ca', Target: '/run/ca', ReadOnly: true },
  ]);
  expect(created['beetle-lab-agent']!.HostConfig.Mounts.some((mount) => String(mount.Target).startsWith('/run/'))).toBe(
    false,
  );
  // A secret inside the data volume, or under no mount at all, is refused before anything starts.
  for (const path of ['/srv/beetle/password', '/nowhere/password']) {
    const refused = composeCandidate({
      ...input(docker),
      storeEnvironment: [`BEETLE_DATABASE_PASSWORD_FILE=${path}`],
    }).start();
    await expect(refused).rejects.toMatchObject({ code: 'inspection' });
  }
});
