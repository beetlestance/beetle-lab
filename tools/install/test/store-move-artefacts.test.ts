import { afterEach, beforeEach, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fixture } from './fixtures.js';
import { inspectReadyConfiguration, provisionFreshInstallation } from '../index.js';
import { BindingChangedError, MoveBlockedError, ProvisionError } from '../types.js';
import type { ProvisionContext } from '../types.js';
import { configurationStatePath } from '../src/configuration.js';
import { installedRequest } from '../src/installed-request.js';
import {
  assertStoreMoveSettled,
  moveArtefactStore,
  projectArtefactMoveFact,
  readStoreMoveRecord,
  storeMoveArguments,
} from '../store-move/index.js';
import type { StoreMoveInput, StoreMoveSeam } from '../store-move/index.js';
import { publishedPath } from '../store-move/local.js';
import { openBackendRecovery } from '../../../app/src/bootstrap/recovery-control/index.js';
import { readMovedOutputs } from '../../../app/src/bootstrap/configuration.js';
import type { ArtefactStoreSettings } from '../../../app/src/bootstrap/store-binding.js';
import type {
  ArtefactCursor,
  OutputBinding,
  OutputFileRecord,
} from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import type { DockerRequest, DockerReply } from '../../../agent/src/backends/docker/index.js';
import { FakeS3 } from '../../../app/test/object-store/fake-s3.js';

// Decision 049: `setup store move artefacts` against a provisioned installation and the in-process fake S3.
const f = fixture();
let fake: FakeS3;
const scratch: string[] = [];
beforeEach(async () => {
  fake = await new FakeS3().start();
});
afterEach(async () => {
  await fake.stop();
  await Promise.all(scratch.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const environment = { env: { AWS_ACCESS_KEY_ID: 'AKIDTEST', AWS_SECRET_ACCESS_KEY: 'test-secret' }, home: undefined };
const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const ops = { first: id(0xa1), second: id(0xa2), third: id(0xa3) };
const settings = (): ArtefactStoreSettings => ({
  kind: 's3',
  bucket: 'beetle',
  endpoint: fake.endpoint,
  region: 'us-east-1',
  prefix: 'lab',
  forcePathStyle: true,
});
function artefact(n: number, content: Buffer): OutputFileRecord {
  return {
    binding: {
      key: {
        runId: id(0x100 + n),
        attempt: {
          organizationId: id(1),
          workspaceId: id(2),
          attemptId: id(0x200 + n),
          intentDigest: 'a'.repeat(64),
          generation: 1,
        },
      },
      journalAuthority: id(5),
    },
    artifact: {
      ordinal: 0,
      artifactId: id(0x300 + n),
      token: id(0x400 + n),
      bytes: content.length,
      sha256: sha(content),
      offset: content.length,
      phase: 'published',
      identity: 'f'.repeat(64),
      writer: null,
      version: 4,
    },
  };
}
const key = (record: OutputFileRecord) =>
  `beetle/lab/published/${id(1)}/${id(2)}/${record.binding.key.runId}/${record.binding.key.attempt.attemptId}/${record.artifact.token}`;
const contents = [Buffer.from('first artefact\n'), Buffer.alloc(70_000, 7), Buffer.from('third\n')];

async function setup(options: { live?: () => boolean } = {}) {
  const e = await f.setup();
  const installed = await provisionFreshInstallation(e.request, e.context);
  const home = await realpath(await mkdtemp(join(tmpdir(), 'beetle-store-move-')));
  scratch.push(home);
  const backendData = installed.paths.backendData;
  await mkdir(join(backendData, 'outputs', 'published'), { recursive: true, mode: 0o700 });
  const records = contents.map((content, n) => artefact(n, content));
  for (const [n, record] of records.entries()) {
    const path = publishedPath(backendData, record);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, contents[n]!, { mode: 0o600 });
  }
  const docker = {
    async request(input: DockerRequest): Promise<DockerReply> {
      if (input.path.startsWith('/v1.47/containers/json?'))
        return { ok: true, status: 200, body: options.live?.() ? [{ State: 'running' }] : [] };
      if (input.path.startsWith('/v1.47/containers/')) return { ok: true, status: 404, body: null };
      return e.context.docker.request(input);
    },
  };
  const context = (): ProvisionContext => ({ ...e.context, docker, deadline: performance.now() + 30_000 });
  // Two artefacts per page, so the checkpoint and resume cross a page boundary.
  const page = (cursor: ArtefactCursor) => {
    if (cursor.lane === 'exports') return { records: [], next: null };
    const after = records
      .filter((record) => cursor.after === null || record.binding.key.attempt.attemptId > cursor.after)
      .slice(0, 2);
    return {
      records: after,
      next:
        after.length < 2
          ? { lane: 'exports' as const, after: null }
          : { lane: 'runs' as const, after: after.at(-1)!.binding.key.attempt.attemptId },
    };
  };
  const input = (
    to: 'external' | 'local',
    operationId: string,
    seam: StoreMoveSeam = {},
    values: ArtefactStoreSettings | null = settings(),
  ): StoreMoveInput => ({
    request: e.request,
    to,
    operationId,
    settings: values,
    recordDirectory: join(home, 'store-move'),
    upgradeDirectory: join(home, 'upgrade'),
    seam: { s3: { environment }, inspect: () => [], page, ...seam },
  });
  const move = (
    to: 'external' | 'local',
    operationId: string,
    seam?: StoreMoveSeam,
    values?: ArtefactStoreSettings | null,
  ) => moveArtefactStore(input(to, operationId, seam, values), context());
  return {
    ...e,
    installed,
    home,
    backendData,
    records,
    context,
    move,
    input,
    selector: async () => JSON.parse(await readFile(configurationStatePath(e.root), 'utf8')) as Record<string, unknown>,
    fact: async () =>
      JSON.parse(await readFile(join(backendData, 'artefact-move.json'), 'utf8')) as Record<string, unknown>,
    object: (record: OutputFileRecord) => fake.objects.get(key(record)),
    file: (record: OutputFileRecord<OutputBinding>) => publishedPath(backendData, record),
    start: (stores: ArtefactStoreSettings | null) => installedRequest(e.request, { ...context(), stores }),
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (error: unknown) =>
      error instanceof ProvisionError
        ? `${error.code}${'items' in error ? `:${String(error.items)}` : ''}`
        : String(error),
  );
async function expectLocal(e: Setup) {
  expect((await e.selector()).stores).toBeUndefined();
  await expectFiles(e);
}
async function expectFiles(e: Setup) {
  for (const [n, record] of e.records.entries()) {
    expect(await readFile(e.file(record))).toEqual(contents[n]);
    expect((await stat(e.file(record))).mode & 0o777).toBe(0o600);
  }
}
async function expectExternal(e: Setup, operationId: string) {
  expect((await e.selector()).stores).toEqual({
    artefacts: { ...settings(), installationId: e.installed.installationId },
  });
  for (const [n, record] of e.records.entries()) expect(e.object(record)?.body.equals(contents[n]!)).toBe(true);
  expect(e.object(e.records[0]!)?.meta['x-amz-meta-beetle-move']).toBe(operationId);
}
/** Bound to S3 by a finished move, with the local sources removed by the operator. */
async function external(e: Setup) {
  await e.move('external', ops.first);
  for (const record of e.records) await unlink(e.file(record));
}

it('parses only the exact store move arguments', () => {
  expect(storeMoveArguments([])).toBeUndefined();
  expect(storeMoveArguments(['store', 'move', 'artefacts', '--to', 'local', '--operation-id', ops.first])).toEqual({
    store: 'artefacts',
    to: 'local',
    operationId: ops.first,
  });
  expect(storeMoveArguments(['store', 'move', 'metadata', '--to', 'external', '--operation-id', ops.first])).toEqual({
    store: 'metadata',
    to: 'external',
    operationId: ops.first,
  });
  for (const args of [
    ['store'],
    ['store', 'move', 'inputs', '--to', 'local', '--operation-id', ops.first],
    ['store', 'move', 'artefacts', '--to', 's3', '--operation-id', ops.first],
    ['store', 'move', 'artefacts', '--to', 'local', '--operation-id', 'x'],
    ['store', 'move', 'artefacts', '--operation-id', ops.first, '--to', 'local'],
  ])
    expect(() => storeMoveArguments(args)).toThrow(expect.objectContaining({ code: 'invalid_input' }));
});
it('moves local → S3 → local, keeps the sources, and lets the binding follow each switch', async () => {
  const e = await setup();
  await expect(e.start(settings())).rejects.toBeInstanceOf(BindingChangedError);
  expect(await e.move('external', ops.first)).toEqual({
    installationId: e.installed.installationId,
    operationId: ops.first,
    status: 'moved',
    to: 'external',
    artefacts: 3,
    bytes: 70_021,
  });
  await expectExternal(e, ops.first);
  expect(fake.objects.get('beetle/lab/beetle-installation.json')).toBeDefined();
  expect(await e.fact()).toMatchObject({
    version: 1,
    operationId: ops.first,
    state: 'switched',
    to: 's3',
    movedAt: expect.any(String),
  });
  expect((await readMovedOutputs(e.backendData)).s3).toEqual({
    operationId: ops.first,
    movedAtMs: Date.parse(String((await e.fact()).movedAt)),
  });
  await expectFiles(e);
  await expect(e.start(settings())).resolves.toBeDefined();
  await expect(e.start(null)).rejects.toBeInstanceOf(BindingChangedError);
  expect(await e.move('external', ops.first)).toMatchObject({ status: 'unchanged' });
  for (const record of e.records) await unlink(e.file(record));
  expect(await e.move('local', ops.second)).toMatchObject({ status: 'moved', to: 'local', artefacts: 3 });
  await expectLocal(e);
  expect(await e.fact()).toMatchObject({ operationId: ops.second, state: 'switched', to: 'local' });
  await expect(e.start(null)).resolves.toBeDefined();
  await expect(e.start(settings())).rejects.toBeInstanceOf(BindingChangedError);
  // Back again: the bucket still holds the first move's copies, which this move replaces as its own.
  expect(await e.move('external', ops.third)).toMatchObject({ status: 'moved' });
  await expectExternal(e, ops.third);
});
// The installer validates the recorded binding offline; its own environment has no BEETLE_S3_*.
it('reads the ready configuration and replays setup after each switch', async () => {
  const e = await setup();
  const ready = (stores: ArtefactStoreSettings | null) =>
    inspectReadyConfiguration(e.request, { ...e.context(), stores });
  const replay = (stores: ArtefactStoreSettings | null) =>
    provisionFreshInstallation(e.request, { ...e.context(), stores });
  await e.move('external', ops.first);
  await expect(ready(settings())).resolves.toMatchObject({ readiness: 'configuration_only' });
  await expect(replay(settings())).resolves.toMatchObject({ status: 'unchanged' });
  for (const record of e.records) await unlink(e.file(record));
  await e.move('local', ops.second);
  await expect(ready(null)).resolves.toMatchObject({ readiness: 'configuration_only' });
  await expect(replay(null)).resolves.toMatchObject({ status: 'unchanged' });
});
const externalSteps = ['recorded', 'fact', 'marker', 'artefact', 'page', 'switching', 'renamed', 'switched_fact'];
it.each(externalSteps)('local → S3: a crash after %s resumes with the same operation ID', async (name) => {
  const e = await setup();
  const crash = (step: string) => {
    if (step === name) throw new Error('crash');
  };
  await expect(e.move('external', ops.first, { step: crash })).rejects.toThrow('crash');
  await expect(assertStoreMoveSettled(join(e.home, 'store-move'))).rejects.toMatchObject({
    code: 'store_move_required',
  });
  if (name !== 'recorded' && name !== 'switched_fact')
    await expect(readMovedOutputs(e.backendData)).rejects.toMatchObject({ code: 'store_move_required' });
  expect(await code(e.move('external', ops.second))).toBe('store_move_required');
  expect(await e.move('external', ops.first)).toMatchObject({ status: 'moved', artefacts: 3, bytes: 70_021 });
  await expectExternal(e, ops.first);
  expect(await e.fact()).toMatchObject({ operationId: ops.first, state: 'switched', to: 's3' });
  await assertStoreMoveSettled(join(e.home, 'store-move'));
});
const localSteps = ['recorded', 'fact', 'artefact', 'page', 'switching', 'renamed', 'switched_fact'];
it.each(localSteps)('S3 → local: a crash after %s resumes with the same operation ID', async (name) => {
  const e = await setup();
  await external(e);
  const crash = (step: string) => {
    if (step === name) throw new Error('crash');
  };
  await expect(e.move('local', ops.second, { step: crash })).rejects.toThrow('crash');
  await expect(assertStoreMoveSettled(join(e.home, 'store-move'))).rejects.toMatchObject({
    code: 'store_move_required',
  });
  expect(await e.move('local', ops.second)).toMatchObject({ status: 'moved', to: 'local', artefacts: 3 });
  await expectLocal(e);
  expect(await e.fact()).toMatchObject({ operationId: ops.second, state: 'switched', to: 'local' });
});
it('stops without switching when a local source fails verification or is missing', async () => {
  const e = await setup();
  await writeFile(e.file(e.records[1]!), Buffer.alloc(70_000, 8));
  expect(await code(e.move('external', ops.first))).toBe('recovery_required');
  expect((await e.selector()).stores).toBeUndefined();
  await expect(readFile(join(e.backendData, 'artefact-move.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readStoreMoveRecord(join(e.home, 'store-move'))).toMatchObject({ state: 'failed' });
  await assertStoreMoveSettled(join(e.home, 'store-move'));
  await unlink(e.file(e.records[1]!));
  expect(await code(e.move('external', ops.first))).toBe('recovery_required');
  expect((await e.selector()).stores).toBeUndefined();
});
it('stops without switching when the stored checksum does not match the upload', async () => {
  const e = await setup();
  fake.fault = (request) =>
    request.method === 'HEAD' && request.key.includes('/published/') && fake.objects.has(request.key)
      ? { corruptChecksum: true }
      : undefined;
  expect(await code(e.move('external', ops.first))).toBe('recovery_required');
  expect((await e.selector()).stores).toBeUndefined();
});
it('stops without switching when an S3 source is missing or its bytes differ', async () => {
  const e = await setup();
  await external(e);
  const object = e.object(e.records[2]!)!;
  object.body = Buffer.from('thirx\n');
  expect(await code(e.move('local', ops.second))).toBe('recovery_required');
  expect((await e.selector()).stores).toBeDefined();
  expect(await e.fact()).toMatchObject({ operationId: ops.first, state: 'switched', to: 's3' });
  await expect(stat(e.file(e.records[2]!))).rejects.toMatchObject({ code: 'ENOENT' });
  fake.objects.delete(key(e.records[2]!));
  expect(await code(e.move('local', ops.third))).toBe('recovery_required');
  expect((await e.selector()).stores).toBeDefined();
});
it("stops with conflict on a different object or file under an artefact's name", async () => {
  const e = await setup();
  const record = e.records[0]!;
  fake.objects.set(key(record), { body: Buffer.from('other'), etag: '"x"', checksum: 'eA==', meta: {} });
  expect(await code(e.move('external', ops.first))).toBe('conflict');
  expect((await e.selector()).stores).toBeUndefined();
  expect(await readStoreMoveRecord(join(e.home, 'store-move'))).toMatchObject({ state: 'failed' });
});
it("stops with conflict on another installation's marker or a different local file", async () => {
  const e = await setup();
  await external(e);
  await writeFile(e.file(e.records[0]!), 'not the artefact', { mode: 0o600 });
  expect(await code(e.move('local', ops.second))).toBe('conflict');
  expect((await e.selector()).stores).toBeDefined();
  const other = await setup();
  expect(await code(other.move('external', ops.first))).toBe('conflict');
  expect((await other.selector()).stores).toBeUndefined();
});
it('refuses while work is unfinished or a container is live, writing nothing', async () => {
  let live = false;
  const e = await setup({ live: () => live });
  expect(await code(e.move('external', ops.first, { inspect: () => ['runs', 'output_slots'] }))).toBe(
    'move_blocked:runs,output_slots',
  );
  live = true;
  expect(await code(e.move('external', ops.first))).toBe('move_blocked:engine_containers');
  await expect(readFile(join(e.home, 'store-move', 'artefacts.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(join(e.backendData, 'artefact-move.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(fake.log).toEqual([]);
  await expect(e.move('external', ops.first, { inspect: () => ['runs'] })).rejects.toBeInstanceOf(MoveBlockedError);
});
it('refuses a second move while the leases are held, and a second move in this process', async () => {
  const e = await setup();
  const lease = openBackendRecovery(join(e.backendData, 'recovery-control.sqlite'), e.installed.installationId);
  try {
    expect(await code(e.move('external', ops.first))).toBe('conflict');
  } finally {
    lease.close();
  }
  // The first call claims the process's single operation before its first await.
  const first = e.move('external', ops.first);
  const second = e.move('external', ops.second);
  expect(await code(second)).toBe('conflict');
  expect(await first).toMatchObject({ status: 'moved' });
});
it('refuses a move in the wrong direction or with other S3 settings than recorded', async () => {
  const e = await setup();
  expect(await code(e.move('local', ops.first))).toBe('conflict');
  expect(await code(e.move('external', ops.first, {}, null))).toBe('binding_changed:artefact_store');
  await e.move('external', ops.first);
  expect(await code(e.move('external', ops.second))).toBe('conflict');
  expect(await code(e.move('local', ops.second, {}, { ...settings(), prefix: 'other' }))).toBe(
    'binding_changed:artefact_store',
  );
});
it('reprojects the switched fact on ordinary setup, and the previous one after a failed move', async () => {
  const e = await setup();
  const directory = join(e.home, 'store-move');
  await e.move('external', ops.first);
  const switched = await e.fact();
  await unlink(join(e.backendData, 'artefact-move.json'));
  await projectArtefactMoveFact(directory, e.backendData);
  expect(await e.fact()).toEqual(switched);
  for (const record of e.records) await unlink(e.file(record));
  e.object(e.records[0]!)!.body = Buffer.from('changed\n');
  expect(await code(e.move('local', ops.second))).toBe('recovery_required');
  await projectArtefactMoveFact(directory, e.backendData);
  expect(await e.fact()).toEqual(switched);
});
