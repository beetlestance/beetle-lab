import { afterEach, expect, it } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import type { DockerRequest, DockerReply } from '../../../agent/src/backends/docker/index.js';
import {
  assertMoveSettled,
  assertNoHostData,
  moveArguments,
  moveInstallationData,
  projectMoveFact,
  readMoveRecord,
} from '../move/index.js';
import type { MoveInput } from '../move/index.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const operationId = '00000000-0000-4000-8000-0000000000aa';
class Docker {
  readonly calls: DockerRequest[] = [];
  containers: unknown[] = [];
  async request(input: DockerRequest): Promise<DockerReply> {
    this.calls.push(input);
    return { ok: true, status: 200, body: this.containers };
  }
}
async function fixture() {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'beetle-move-')));
  roots.push(parent);
  const host = join(parent, 'host');
  const home = join(parent, 'volume');
  await mkdir(join(host, 'data/agent/staging/task'), { recursive: true, mode: 0o700 });
  await mkdir(join(host, 'data/config'), { recursive: true, mode: 0o700 });
  await mkdir(join(host, 'upgrade'), { mode: 0o700 });
  await writeFile(join(host, 'bootstrap.sqlite'), 'gate', { mode: 0o600 });
  await writeFile(join(host, 'data/config/agent.json'), '{"synthetic":true}', { mode: 0o400 });
  await writeFile(join(host, 'data/agent/staging/task/offer.json'), Buffer.alloc(200_000, 7), { mode: 0o600 });
  await chmod(join(host, 'data/agent/staging'), 0o750);
  await mkdir(home, { mode: 0o700 });
  const docker = new Docker();
  let blockers: string[] = [];
  const input = (overrides: Partial<MoveInput> = {}): MoveInput => ({
    home,
    hostHome: host,
    operationId,
    project: 'beetle-lab',
    request: async () => {
      throw new Error('Not used with the inspect seam');
    },
    context: {
      signal: new AbortController().signal,
      deadline: performance.now() + 30_000,
      docker,
      agentWorkerUrl: new URL('file:///unused'),
      backendWorkerUrl: new URL('file:///unused'),
    },
    inspect: async () => ({ installationId: '00000000-0000-4000-8000-000000000010', items: blockers }),
    ...overrides,
  });
  return { host, home, docker, input, block: (items: string[]) => (blockers = items) };
}
it('parses only the exact move-data arguments', () => {
  expect(moveArguments([])).toBeUndefined();
  expect(moveArguments(['upgrade'])).toBeUndefined();
  expect(moveArguments(['move-data', '--operation-id', operationId])).toEqual({ operationId });
  for (const args of [['move-data'], ['move-data', '--operation-id', 'not-a-uuid'], ['move-data', '--id', operationId]])
    expect(() => moveArguments(args)).toThrow(expect.objectContaining({ code: 'invalid_input' }));
});
it('copies bytes and modes into the volume, verifies them and leaves the host folder untouched', async () => {
  const e = await fixture();
  const before = await readdir(e.host, { recursive: true });
  const result = await moveInstallationData(e.input());
  expect(result).toMatchObject({ status: 'moved', operationId, installationId: '00000000-0000-4000-8000-000000000010' });
  expect((await readdir(e.home)).sort()).toEqual(['bootstrap.sqlite', 'data', 'move', 'upgrade']);
  expect(await readFile(join(e.home, 'data/agent/staging/task/offer.json'))).toEqual(Buffer.alloc(200_000, 7));
  expect((await stat(join(e.home, 'data/config/agent.json'))).mode & 0o777).toBe(0o400);
  expect((await stat(join(e.home, 'data/agent/staging'))).mode & 0o777).toBe(0o750);
  expect(await readdir(e.host, { recursive: true })).toEqual(before);
  expect(await readMoveRecord(e.home)).toMatchObject({ state: 'moved', entries: result.entries });
  await expect(assertMoveSettled(e.home)).resolves.toBeUndefined();
  // Rerunning the same operation is a no-op; another ID is a conflict.
  await expect(moveInstallationData(e.input())).resolves.toMatchObject({ status: 'moved', entries: result.entries });
  await expect(
    moveInstallationData(e.input({ operationId: '00000000-0000-4000-8000-0000000000bb' })),
  ).rejects.toMatchObject({ code: 'conflict' });
});
it('projects the settled move for the backend once, and nothing before it settles', async () => {
  const e = await fixture();
  const fact = join(e.home, 'data/backend/move.json');
  await projectMoveFact(e.home);
  await expect(stat(join(e.home, 'data/backend'))).rejects.toMatchObject({ code: 'ENOENT' });
  await moveInstallationData(e.input());
  await mkdir(join(e.home, 'data/backend'), { mode: 0o700 });
  await projectMoveFact(e.home);
  const record = (await readMoveRecord(e.home))!;
  const value = JSON.parse(await readFile(fact, 'utf8')) as unknown;
  expect(value).toEqual({ version: 1, operationId, movedAt: record.updatedAt });
  expect(new Date(record.updatedAt).toISOString()).toBe(record.updatedAt);
  expect((await stat(fact)).mode & 0o777).toBe(0o600);
  const written = (await stat(fact, { bigint: true })).mtimeNs;
  await projectMoveFact(e.home);
  expect((await stat(fact, { bigint: true })).mtimeNs).toBe(written);
});
it('refuses while services or engines run, before reading any file', async () => {
  const e = await fixture();
  e.docker.containers = [{ State: 'running', Labels: { 'com.docker.compose.service': 'backend' } }];
  await expect(moveInstallationData(e.input())).rejects.toMatchObject({
    code: 'move_blocked',
    items: ['services', 'engine_containers'],
  });
  expect(await readdir(e.home)).toEqual([]);
  e.docker.containers = [{ State: 'running', Labels: { 'com.docker.compose.service': 'setup' } }];
  await expect(moveInstallationData(e.input())).resolves.toMatchObject({ status: 'moved' });
});
it('removes its copy and records the refusal when the copied installation has unfinished work', async () => {
  const e = await fixture();
  e.block(['runs', 'journal_attempts']);
  await expect(moveInstallationData(e.input())).rejects.toMatchObject({
    code: 'move_blocked',
    items: ['runs', 'journal_attempts'],
  });
  expect(await readdir(e.home)).toEqual(['move']);
  expect(await readMoveRecord(e.home)).toMatchObject({ state: 'blocked' });
  await expect(assertMoveSettled(e.home)).rejects.toMatchObject({ code: 'move_required' });
  e.block([]);
  await expect(moveInstallationData(e.input())).resolves.toMatchObject({ status: 'moved' });
});
it('never copies into a volume that already holds an installation, or from a folder with links', async () => {
  const e = await fixture();
  await mkdir(join(e.home, 'data'));
  await expect(moveInstallationData(e.input())).rejects.toMatchObject({ code: 'unsafe_root' });
  await rm(join(e.home, 'data'), { recursive: true });
  await symlink('/etc/passwd', join(e.host, 'data/config/link'));
  await expect(moveInstallationData(e.input())).rejects.toMatchObject({ code: 'unsafe_root' });
});
it('refuses a fresh install beside pre-volume host data only', async () => {
  const e = await fixture();
  await expect(assertNoHostData(e.host)).rejects.toMatchObject({ code: 'move_required' });
  await expect(assertNoHostData(e.home)).resolves.toBeUndefined();
  await expect(assertNoHostData(join(e.home, 'missing'))).resolves.toBeUndefined();
  await expect(assertNoHostData(undefined)).resolves.toBeUndefined();
});
