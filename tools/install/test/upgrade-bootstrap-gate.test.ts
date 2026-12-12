import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ComposeGate } from '../compose/gate.js';
import { agentSpec, backendSpec } from '../upgrade/candidate.js';
import type { ComposeCandidate } from '../upgrade/candidate.js';
import { prepared, setup } from './upgrade-fixture.js';
import type { Setup } from './upgrade-fixture.js';

/**
 * `bootstrap.sqlite` is backed up but never restored: nothing between the backup and a rollback
 * writes it. Setup's gate opens it only to hold an exclusive lock and commits no change after
 * the fresh installation; the candidate and the services mount only `data/` subpaths of the
 * volume, never the home where the gate lives.
 */
const sha = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex');
const digest = 'a'.repeat(64);
/** The real Compose gate over the fixture's home, as setup holds it for every command. */
function gate(e: Setup) {
  return new ComposeGate({ path: e.outside, assertPins: async () => {} }, { uid: process.getuid!(), gid: process.getgid!() });
}
async function held<T>(e: Setup, action: () => Promise<T>): Promise<T> {
  const owned = gate(e);
  let success = false;
  try {
    await owned.open(false, digest);
    owned.matchInstallation(e.installed.installationId);
    const result = await action();
    success = true;
    return result;
  } finally {
    await owned.close(success);
  }
}

it('leaves bootstrap.sqlite byte for byte unchanged across prepare, the health check and rollback', async () => {
  const e = await setup();
  await rm(e.extra);
  const fresh = gate(e);
  await fresh.open(true, digest);
  await fresh.ready(e.installed.installationId);
  await fresh.close(true);
  const installed = await sha(e.extra);

  const { operationId } = await held(e, () => prepared(e));
  expect(e.candidate.starts).toBe(1);
  expect(await sha(e.extra)).toBe(installed);
  const manifest = JSON.parse(
    await readFile(join(e.outside, 'upgrade', operationId!, 'backup', 'manifest.json'), 'utf8'),
  ) as { entries: { path: string; sha256: string | null }[] };
  expect(manifest.entries.find((entry) => entry.path === 'extra/bootstrap.sqlite')?.sha256).toBe(installed);
  // The fenced start (ordinary setup) and a failed command hold the same gate.
  await held(e, async () => undefined);
  await expect(held(e, () => Promise.reject(new Error('synthetic failure')))).rejects.toThrow('synthetic');
  expect(await sha(e.extra)).toBe(installed);
  expect(await held(e, () => e.run('rollback'))).toMatchObject({ status: 'rolled_back' });
  expect(await sha(e.extra)).toBe(installed);
});

it('never mounts the volume root, where bootstrap.sqlite lives, into the candidate', () => {
  const unused = { request: async () => ({ ok: true as const, status: 500, body: null }) };
  const input = {
    docker: unused,
    root: '/srv/beetle/data',
    home: '/srv/beetle',
    agentImage: 'sha256:' + 'd'.repeat(64),
    backendImage: 'beetle-lab-backend:2.1.0',
    operationId: '00000000-0000-4000-8000-0000000000c1',
  } as unknown as ComposeCandidate;
  const shared = { volume: 'beetle-lab-data', socket: '/var/run/docker.sock', self: 'f'.repeat(64) };
  for (const spec of [agentSpec(input, shared), backendSpec(input, shared)]) {
    const mounts = (spec.HostConfig as { Mounts: { Type: string; VolumeOptions?: { Subpath?: string } }[] }).Mounts;
    const volumes = mounts.filter((mount) => mount.Type === 'volume');
    expect(volumes.length).toBeGreaterThan(0);
    for (const mount of volumes) expect(mount.VolumeOptions?.Subpath).toMatch(/^data\//u);
  }
});
