import { expect, it } from 'vitest';
import { stagingVolume, verifyInstallation } from '../../src/staging/index.js';
import { fixture, operation } from './fixtures.js';

const f = fixture();
const name = 'beetle-lab-data';
const subpath = 'data/agent/staging';
/** The agent's own staging root as Docker reports a volume subpath mount (decision 037). */
function asVolume(agent: Record<string, unknown>, root: string): void {
  agent.Mounts = [{ Type: 'volume', Name: name, Source: `/var/lib/docker/volumes/${name}/_data`, Destination: root,
    Driver: 'local', Mode: 'z', RW: true, Propagation: '' }];
  agent.HostConfig = { Mounts: [{ Type: 'volume', Source: name, Target: root, VolumeOptions: { Subpath: subpath } }] };
}
it('verifies a local volume root and records its name and subpath', async () => {
  const e = await f.environment();
  asVolume(e.transport.agent, e.rootPath);
  const verified = await verifyInstallation({ configuration: e.configuration, transport: e.transport, operation: operation() });
  if (!verified.ok) throw new Error(verified.reason);
  expect(stagingVolume(verified.value)).toEqual({ name, subpath });
});
it('records no volume for a bind root', async () => {
  const e = await f.environment();
  expect(stagingVolume(e.options.root)).toBeUndefined();
});
it.each(['driver', 'readonly', 'name', 'requested', 'subpath', 'climbing', 'duplicate', 'requestedReadonly'])(
  'rejects a volume root with %s mismatch', async (field) => {
    const e = await f.environment();
    const agent = e.transport.agent;
    asVolume(agent, e.rootPath);
    const mount = (agent.Mounts as Record<string, unknown>[])[0]!;
    const requested = (agent.HostConfig as { Mounts: Record<string, unknown>[] }).Mounts;
    const mutations: Record<string, () => void> = {
      driver: () => { mount.Driver = 'nfs'; },
      readonly: () => { mount.RW = false; },
      name: () => { mount.Name = 'other-volume'; },
      requested: () => { requested[0]!.Source = 'other-volume'; },
      subpath: () => { requested[0]!.VolumeOptions = {}; },
      climbing: () => { requested[0]!.VolumeOptions = { Subpath: '../escape' }; },
      duplicate: () => { requested.push({ ...requested[0] }); },
      requestedReadonly: () => { requested[0]!.ReadOnly = true; },
    };
    mutations[field]!();
    expect(await verifyInstallation({ configuration: e.configuration, transport: e.transport, operation: operation() }))
      .toEqual({ ok: false, reason: 'installation' });
  });
