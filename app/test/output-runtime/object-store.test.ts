import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chmod, lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openOutputRuntime } from '../../src/bootstrap/output-runtime/index.js';
import type { ExternalOutputStore } from '../../src/bootstrap/output-runtime/index.js';
import { writeS3InstallationMarker } from '../../src/adapters/outbound/object-store/index.js';
import { openLocalOutputBytes } from '../../src/adapters/outbound/files/outputs/index.js';
import { OutputByteError } from '../../src/ports/output-bytes.js';
import type { OutputFileRecord } from '../../src/ports/output-bytes.js';
import { FakeS3 } from '../object-store/fake-s3.js';
import { environment, INSTALLATION, context, finish, record } from '../object-store/fixture.js';
import { fixture } from './fixture.js';

// Decision 044: with a binding, the output runtime publishes to S3 over the same local staging
// roots and lease; every remote job's outcome reaches the store's health.
let fake: FakeS3; const roots: string[] = [];
beforeEach(async () => { fake = await new FakeS3().start(); });
afterEach(async () => { await fake.stop(); await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });
async function directory() {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'beetle-output-s3-'))); await chmod(path, 0o700); roots.push(path); return path;
}
function store(state: 'reachable' | 'unreachable' = 'reachable') {
  const config = { bucket: 'beetle', endpoint: fake.endpoint, region: 'us-east-1', forcePathStyle: true, installationId: INSTALLATION };
  const health = { observe: vi.fn<(error?: unknown) => void>(), state: () => state };
  return { kind: 's3' as const, config, seam: { environment }, health } satisfies ExternalOutputStore;
}
const published = (): OutputFileRecord => { const value = record(Buffer.from('synthetic')); return { ...value, artifact: { ...value.artifact, phase: 'published', writer: null, identity: 'a'.repeat(64), offset: value.artifact.bytes } }; };
const sink = { write: async () => undefined };
async function open(external: ExternalOutputStore) {
  const f = fixture(); f.outputs.scan.mockResolvedValue({ items: [], nextCursor: null });
  const runtime = await openOutputRuntime({ ...f.options, dataRoot: await directory() }, external);
  return { f, runtime };
}

it('opens over local staging roots without contacting the store, and holds the single namespace', async () => {
  const external = store(); const { f, runtime } = await open(external);
  try {
    expect(fake.log).toEqual([]);
    expect((await lstat(join(roots[0]!, 'outputs/namespace.sqlite'))).isFile()).toBe(true);
    await expect(openLocalOutputBytes({ stagingRoot: join(roots[0]!, 'outputs/staging'), publishedRoot: join(roots[0]!, 'outputs/published'), leasePath: join(roots[0]!, 'outputs/namespace.sqlite'), createLease: false })).rejects.toMatchObject({ code: 'busy' });
  } finally { await runtime.close(); f.dispose(); }
});

it('refuses a published read before any request while the store is unreachable', async () => {
  const { f, runtime } = await open(store('unreachable'));
  try {
    const value = published();
    await expect(finish(runtime.publishedBytes!.read({ record: value, start: 0, endExclusive: value.artifact.bytes, sink }, context()))).rejects.toMatchObject({ code: 'unavailable' });
    expect(fake.log).toEqual([]);
  } finally { await runtime.close(); f.dispose(); }
});

it('reports an unavailable read to the health and passes the error through', async () => {
  await writeS3InstallationMarker(store().config, { timeoutMs: 5000, seam: { environment } });
  const external = store(); const { f, runtime } = await open(external);
  fake.fault = () => ({ status: 500 });
  try {
    const value = published();
    await expect(finish(runtime.publishedBytes!.read({ record: value, start: 0, endExclusive: value.artifact.bytes, sink }, context()))).rejects.toMatchObject({ code: 'unavailable' });
    await vi.waitFor(() => expect(external.health.observe).toHaveBeenCalledWith(expect.objectContaining({ code: 'unavailable' })));
    expect(f.options.onFailure).not.toHaveBeenCalled();
  } finally { await runtime.close(); f.dispose(); }
});

it('cancels a hanging read when the caller aborts, and closes promptly', async () => {
  const external = store(); const { f, runtime } = await open(external);
  fake.fault = () => ({ hang: true });
  try {
    const value = published(); const abort = new AbortController();
    const job = runtime.publishedBytes!.read({ record: value, start: 0, endExclusive: value.artifact.bytes, sink }, { ...context(), signal: abort.signal });
    await vi.waitFor(() => expect(fake.log.some((entry) => entry.status === 0)).toBe(true));
    abort.abort();
    await expect(finish(job)).rejects.toBeInstanceOf(OutputByteError);
    await expect(finish(job)).rejects.toMatchObject({ code: 'cancelled' });
  } finally {
    const started = performance.now(); await runtime.close(); f.dispose();
    expect(performance.now() - started).toBeLessThan(5000);
  }
});

it('ends a read that hangs past its deadline as deadline, not as a missing object', async () => {
  const { f, runtime } = await open(store());
  fake.fault = () => ({ hang: true });
  try {
    const value = published();
    await expect(finish(runtime.publishedBytes!.read({ record: value, start: 0, endExclusive: value.artifact.bytes, sink }, { ...context(), deadline: performance.now() + 300 }))).rejects.toMatchObject({ code: 'deadline' });
  } finally { await runtime.close(); f.dispose(); }
});
