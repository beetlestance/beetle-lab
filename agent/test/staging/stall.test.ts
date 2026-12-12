import Fastify from 'fastify';
import { expect, it, vi, afterEach } from 'vitest';
import { readdir } from 'node:fs/promises';
import type * as FsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { runtimeName } from '../../src/backends/docker/index.js';
import { registerStorageHealth } from '../../src/transport/storage-health.js';
import { scope } from '../admission/fixtures.js';
import { fixture } from './fixtures.js';

// Slow-storage decision 6: a stalled staging write fails /healthz with a fixed reason within the
// staging bound, nothing exits, and health recovers once the write returns.
const fault = vi.hoisted(() => ({ onWrite: undefined as (() => Promise<void>) | undefined }));
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof FsPromises>();
  const open: typeof actual.open = async (...args) => {
    const handle = await actual.open(...args);
    if (!String(args[0]).endsWith('input-000.bin')) return handle;
    return new Proxy(handle, { get(target, property) {
      if (property === 'write') return async (...values: unknown[]) => {
        await fault.onWrite?.();
        return Reflect.apply(target.write, target, values);
      };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  };
  return { ...actual, open };
});
const f = fixture();
const servers: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { fault.onWrite = undefined; await Promise.all(servers.splice(0).map(server => server.close())); });
async function health() {
  const server = Fastify(); servers.push(server);
  registerStorageHealth(server, () => 'ready'); await server.ready();
  return async () => { const reply = await server.inject({ url: '/healthz' }); return { code: reply.statusCode, body: reply.json() as Record<string, unknown> }; };
}
it('reports a stalled staging write within its bound and recovers when it returns, publishing no plan', async () => {
  const e = await f.environment(); const probe = await health();
  let entered: () => void = () => undefined; let release: () => void = () => undefined;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  fault.onWrite = async () => { entered(); await held; };
  const task = e.prepare(e.create(), undefined, 1500);
  await started;
  expect(await probe()).toMatchObject({ code: 200, body: { status: 'ok' } });
  // The attempt fails at its own deadline as before; the issued write is still retained.
  expect(await task.result).toEqual({ ok: false, reason: 'deadline' });
  await vi.waitFor(async () => expect(await probe()).toMatchObject({ code: 503,
    body: { status: 'unavailable', storage: 'ready', stall: 'storage_stalled' } }), { timeout: 5000, interval: 50 });
  let quiet = false; void task.quiesced.then(() => { quiet = true; }); await new Promise(resolve => setTimeout(resolve, 50));
  expect(quiet).toBe(false);
  release(); await task.quiesced;
  expect(await probe()).toMatchObject({ code: 200, body: { status: 'ok' } });
  // Unknown outcome: the written input stays as evidence, and no staging metadata or plan appears.
  const name = runtimeName({ ...scope(e.offer), installationId: e.options.profile.installationId });
  expect(await readdir(join(e.rootPath, name, 'input'))).toEqual(['input-000.bin']);
}, 20_000);
