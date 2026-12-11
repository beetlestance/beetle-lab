import { describe, expect, it } from 'vitest';
import { inspectEvidence } from '../../../src/backends/docker/inspect.js';
import { planOutputDirectory, prepareRuntime } from '../../../src/backends/docker/index.js';
import { makeInput, makePlan, payload } from './fixtures.js';

const volume = { name: 'beetle-lab-data', subpath: 'data/agent/staging' };
function volumeInput() {
  const input = makeInput();
  return { ...input, staged: { ...input.staged, volume } };
}
describe('staging from the installation data volume (decision 037)', () => {
  it('mounts each engine folder as a volume subpath with the same read-only rules', () => {
    const plan = makePlan(volumeInput());
    expect(plan.spec.HostConfig.Mounts).toEqual([
      { Type: 'volume', Source: volume.name, Target: '/beetle/input', ReadOnly: true,
        VolumeOptions: { NoCopy: true, Subpath: `${volume.subpath}/${plan.name}/input` } },
      { Type: 'volume', Source: volume.name, Target: '/beetle/output', ReadOnly: false,
        VolumeOptions: { NoCopy: true, Subpath: `${volume.subpath}/${plan.name}/output` } },
      { Type: 'volume', Source: volume.name, Target: '/beetle/secrets', ReadOnly: true,
        VolumeOptions: { NoCopy: true, Subpath: `${volume.subpath}/${plan.name}/secrets` } },
    ]);
    expect(planOutputDirectory(plan)).toBe(volumeInput().staged.output);
  });
  it('keeps bind plans and their digest unchanged', () => {
    const bind = makePlan();
    expect(bind.spec.HostConfig.Mounts.every((mount) => mount.Type === 'bind')).toBe(true);
    expect(planOutputDirectory(bind)).toBe(makeInput().staged.output);
    expect(makePlan(volumeInput()).specDigest).not.toBe(bind.specDigest);
  });
  it.each([
    ['absolute subpath', { ...volume, subpath: '/data/agent/staging' }],
    ['climbing subpath', { ...volume, subpath: 'data/../../etc' }],
    ['empty subpath', { ...volume, subpath: '' }],
    ['trailing slash', { ...volume, subpath: 'data/agent/staging/' }],
    ['bad volume name', { ...volume, name: '../other' }],
  ])('refuses a %s', (_label, bad) => {
    const input = makeInput();
    expect(prepareRuntime({ ...input, staged: { ...input.staged, volume: bad } })).toEqual({ ok: false, reason: 'invalid_input' });
  });
  it('verifies created containers against volume name, driver, subpath and read-only state', () => {
    const plan = makePlan(volumeInput());
    expect(inspectEvidence(payload(plan), plan).ok).toBe(true);
    const wrongSubpath = payload(plan);
    ((wrongSubpath.HostConfig as { Mounts: { VolumeOptions: { Subpath: string } }[] }).Mounts[1]!.VolumeOptions.Subpath = 'data');
    expect(inspectEvidence(wrongSubpath, plan).ok).toBe(false);
    const writable = payload(plan);
    ((writable.Mounts as { RW: boolean }[])[0]!.RW = true);
    expect(inspectEvidence(writable, plan).ok).toBe(false);
    const driver = payload(plan);
    ((driver.Mounts as { Driver: string }[])[2]!.Driver = 'nfs');
    expect(inspectEvidence(driver, plan).ok).toBe(false);
  });
});
