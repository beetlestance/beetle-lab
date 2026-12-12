import { expect, it, vi } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { provisionFreshInstallation, inspectReadyConfiguration } from '../index.js';
import { changeInstalledCapacity } from '../capacity/index.js';
import { upgradeInstallation } from '../upgrade/index.js';
import { settleFencedStart } from '../compose/fenced-start.js';
import { writeUpgradeControl } from '../../../app/src/bootstrap/upgrade-control.js';
import { installedRequest } from '../src/installed-request.js';
import type { UpgradeAction } from '../upgrade/index.js';
import { canonical, digest } from '../src/capture.js';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import type { DockerReply, DockerRequest } from '../../../agent/src/backends/docker/index.js';
import { upgradeNative } from '../upgrade/files.js';
import { configurationStatePath } from '../src/configuration.js';
import { releaseBlockers, releaseIdentity } from '../src/release.js';
import { native } from '../src/files.js';
import { openBackendRecovery } from '../../../app/src/bootstrap/recovery-control/index.js';
import { agentId, code, engineId, nextAgent, nextEngine, prepared, setup, snapshot } from './upgrade-fixture.js';
import type { Setup } from './upgrade-fixture.js';

it('names the upgrade command when images move and keeps recovery_required for other drift', async () => {
  const e = await setup();
  expect((await provisionFreshInstallation(e.request, e.context())).status).toBe('unchanged');
  e.movePins();
  expect(await code(provisionFreshInstallation(e.request, e.context()))).toBe('upgrade_required');
  expect(await code(inspectReadyConfiguration(e.request, e.context()))).toBe('upgrade_required');
  const other = { ...e.request, externalOrigin: 'https://other.invalid' };
  expect(await code(provisionFreshInstallation(other, e.context()))).not.toBe('upgrade_required');
});

it('prepares a fenced, sealed upgrade, then activates and replays as unchanged', async () => {
  const e = await setup();
  const baseline = await readFile(e.installed.paths.receipt);
  const tokenPath = join(e.root, 'config/agent-token');
  const token = await readFile(tokenPath);
  expect(await e.run('status')).toMatchObject({ status: 'none' });
  const result = await prepared(e);
  expect(result).toMatchObject({
    status: 'awaiting_activation',
    installationId: e.installed.installationId,
    to: { agent: nextAgent, engines: [{ imageDigest: nextEngine }] },
    from: { agent: agentId, engines: [{ imageDigest: engineId }] },
    steps: ['configuration', 'journal', 'metadata', 'health'],
  });
  const selector = await e.selector();
  expect(selector.upgradeFence).toBe(result.operationId);
  expect(selector.generation.operationId).toBe(result.operationId);
  expect(await e.loaded()).toEqual({ agent: nextAgent, engine: nextEngine });
  expect(await readFile(e.installed.paths.receipt)).toEqual(baseline);
  expect(await readFile(tokenPath)).toEqual(token);
  expect(e.userVersion()).toBeGreaterThan(0);
  expect((await inspectReadyConfiguration(e.request, e.context())).upgrade).toBe('awaiting_activation');
  // Capacity changes stay closed while the fence is held.
  const increase = { resource: 'outputPool' as const, bytes: 2147483648 };
  const capacity = { request: e.request, operationId: '00000000-0000-4000-8000-000000000096', increase };
  expect(await code(changeInstalledCapacity(capacity, e.context()))).toBe('upgrade_blocked');
  expect(await e.run('prepare')).toMatchObject({ status: 'awaiting_activation', operationId: result.operationId });
  expect(await e.run('activate')).toMatchObject({ status: 'activated' });
  expect(await e.run('activate')).toMatchObject({ status: 'activated' });
  expect((await e.selector()).upgradeFence).toBeUndefined();
  expect((await provisionFreshInstallation(e.request, e.context())).status).toBe('unchanged');
  expect((await inspectReadyConfiguration(e.request, e.context())).upgrade).toBe('none');
  expect(await e.run('prepare')).toMatchObject({ status: 'unchanged' });
  expect(await code(e.run('rollback'))).toBe('upgrade_blocked:activated');
  expect(await readFile(join(e.installed.paths.backendData, 'history-canary'), 'utf8')).toBe('keep');
});

it('refuses live containers and held serving leases before writing anything', async () => {
  const e = await setup();
  e.movePins();
  e.setEngines([{ State: 'running' }]);
  e.setAgentState('running');
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:engine_containers,agent_container');
  expect(await e.run('status')).toMatchObject({ status: 'none' });
  e.setEngines([{ State: 'exited' }]);
  e.setAgentState('created');
  const lease = openBackendRecovery(
    join(e.installed.paths.backendData, 'recovery-control.sqlite'),
    e.installed.installationId,
  );
  try {
    expect(await code(e.run('prepare'))).toBe('conflict');
  } finally {
    lease.close();
  }
  expect(await e.run('status')).toMatchObject({ status: 'none' });
  expect((await e.selector()).upgradeFence).toBeUndefined();
});

/** The disposable test root drops one table's guard triggers so a synthetic blocker row can exist. */
function insertUnguarded(db: DatabaseSync, table: string, sql: string): void {
  const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=?").all(table);
  for (const { name } of triggers) db.exec(`DROP TRIGGER "${String(name)}"`);
  db.prepare(sql).run();
}
it('names nonterminal metadata and Journal work as quiescence blockers', async () => {
  const e = await setup();
  e.movePins();
  const options = { enableForeignKeyConstraints: false };
  const metadata = new DatabaseSync(e.metadataPath, options);
  const journal = new DatabaseSync(join(e.installed.paths.agentJournal, 'journal.sqlite'), options);
  try {
    insertUnguarded(
      metadata,
      'dispatch_outbox',
      "INSERT INTO dispatch_outbox(attempt_id,intent_digest) VALUES ('synthetic','synthetic')",
    );
    insertUnguarded(
      journal,
      'admission_queue',
      "INSERT INTO admission_queue(attempt_id,candidate_json,pending) VALUES ('x','{}',1)",
    );
  } finally {
    metadata.close();
    journal.close();
  }
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:dispatch_outbox,journal_admission_queue');
  expect(await e.run('status')).toMatchObject({ status: 'none' });
});

it('rolls back before activation to the exact sealed bytes, leaving the old images pinned', async () => {
  const e = await setup();
  const before = await snapshot(e.root);
  const result = await prepared(e);
  expect(await snapshot(e.root)).not.toEqual(before);
  await writeFile(e.extra, 'changed-after-backup', { mode: 0o600 });
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', operationId: result.operationId });
  expect(await snapshot(e.root)).toEqual(before);
  expect(await e.loaded()).toEqual({ agent: agentId, engine: engineId });
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back' });
  expect(await code(e.run('activate'))).toBe('upgrade_blocked:not_awaiting_activation');
  // Old pins are still installed, so normal startup names the upgrade again.
  expect(await code(provisionFreshInstallation(e.request, e.context()))).toBe('upgrade_required');
  expect(await e.run('prepare')).toMatchObject({ status: 'awaiting_activation' });
});

it('resumes an interrupted rollback swap after the root moved aside', async () => {
  const e = await setup();
  const before = await snapshot(e.root);
  const result = await prepared(e);
  const rename = upgradeNative.rename;
  const failure = vi.spyOn(upgradeNative, 'rename').mockImplementation(async (from, to) => {
    if (String(from).endsWith('restore.partial')) throw new Error('synthetic swap failure');
    return rename(from, to);
  });
  await expect(e.run('rollback')).rejects.toThrow('synthetic');
  failure.mockRestore();
  expect(await e.run('status')).toMatchObject({ status: 'rolling_back', operationId: result.operationId });
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:rollback_pending');
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back' });
  expect(await snapshot(e.root)).toEqual(before);
});

const faults = [
  ['first receipt', 'upgrade', 'receipt.json', 1],
  ['sealed-backup receipt', 'upgrade', 'receipt.json', 2],
  ['configuration step receipt', 'upgrade', 'receipt.json', 3],
  ['metadata step receipt', 'upgrade', 'receipt.json', 5],
  ['health step receipt', 'upgrade', 'receipt.json', 6],
  ['final receipt', 'upgrade', 'receipt.json', 7],
  ['host record', 'upgrade', 'upgrade-host.json', 1],
  ['backup publication', 'upgrade', 'backup', 1],
  ['selector publication', 'installer', '-upgrade', 1],
] as const;
it.each(faults)('resumes preparation after a failed %s write', async (_label, seam, marker, occurrence) => {
  const e = await setup();
  e.movePins();
  const target = seam === 'upgrade' ? upgradeNative : native;
  const rename = target.rename;
  let seen = 0;
  vi.spyOn(target, 'rename').mockImplementation(async (from, to) => {
    const path = seam === 'upgrade' ? String(to) : String(from);
    if ((seam === 'upgrade' ? path.endsWith(marker) : path.includes(marker)) && ++seen === occurrence)
      throw new Error('synthetic upgrade write failure');
    return rename(from, to);
  });
  await expect(e.run('prepare')).rejects.toThrow('synthetic');
  vi.restoreAllMocks();
  expect(await e.run('prepare')).toMatchObject({ status: 'awaiting_activation' });
  expect(await e.loaded()).toEqual({ agent: nextAgent, engine: nextEngine });
  expect(await e.run('activate')).toMatchObject({ status: 'activated' });
  expect((await provisionFreshInstallation(e.request, e.context())).status).toBe('unchanged');
});

it('refuses activation when images move again, and rollback still restores the old pins', async () => {
  const e = await setup();
  const result = await prepared(e);
  e.movePins('sha256:' + '1'.repeat(64));
  expect(await e.run('prepare')).toMatchObject({ status: 'awaiting_activation', operationId: result.operationId });
  expect(await code(e.run('activate'))).toBe('recovery_required');
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back' });
  expect(await e.loaded()).toEqual({ agent: agentId, engine: engineId });
});

it('records the original image references when an upgrade moves to other ones (decision 040)', async () => {
  const e = await setup();
  const images = { agent: 'ghcr.io/example/beetle-lab-agent:1.1.0', engine: 'ghcr.io/example/beetle-lab-engine:1.1.0' };
  const run = (action: UpgradeAction) =>
    upgradeInstallation(
      {
        request: e.request,
        action,
        upgradeDirectory: join(e.outside, 'upgrade'),
        extras: [{ name: 'bootstrap.sqlite', path: e.extra }],
        ...e.upgradeInput,
      },
      { ...e.context(), images },
    );
  e.movePins();
  expect(await run('prepare')).toMatchObject({ status: 'awaiting_activation' });
  const recorded = { version: 1, recorded: { agent: e.request.agentImage, engine: e.request.engineImage } };
  expect((await e.selector()).imageNames).toEqual(recorded);
  expect(await run('activate')).toMatchObject({ status: 'activated' });
  expect((await e.selector()).imageNames).toEqual(recorded);
  // Later runs under the new references rebuild the recorded request from the selector alone.
  const request = await installedRequest(
    { ...e.request, agentImage: images.agent, engineImage: images.engine },
    { ...e.context(), images },
  );
  expect([request.agentImage, request.engineImage]).toEqual([e.request.agentImage, e.request.engineImage]);
  expect((await inspectReadyConfiguration(request, { ...e.context(), images })).upgrade).toBe('none');
  expect(await run('prepare')).toMatchObject({ status: 'unchanged' });
});

// Decision 040: an installation upgraded under its set-up references records no `imageNames`,
// and Docker prunes the images it was set up with; the references are then found among the
// tags of the images pinned now.
const released = { agent: 'ghcr.io/example/beetle-lab-agent:2.1.0', engine: 'ghcr.io/example/beetle-lab-engine:2.1.0' };
/** The fixture daemon, answering inspection by image ID with only the given tags; other IDs were pruned. */
function tagsOnly(e: Setup, tags: Record<string, string[]>) {
  const daemon = e.context().docker;
  return {
    async request(input: DockerRequest): Promise<DockerReply> {
      const id = /^\/v1\.47\/images\/(sha256%3A[a-f0-9]{64})\/json$/u.exec(input.path)?.[1];
      if (!id) return daemon.request(input);
      const key = decodeURIComponent(id);
      const held = tags[key];
      return held
        ? { ok: true, status: 200, body: { Id: key, RepoTags: held, RepoDigests: [] } }
        : { ok: true, status: 404, body: { message: 'No such image' } };
    },
  };
}
async function upgradedUnderSetupReferences() {
  const e = await setup();
  expect((await prepared(e)).status).toBe('awaiting_activation');
  expect(await e.run('activate')).toMatchObject({ status: 'activated' });
  expect(Object.hasOwn(await e.selector(), 'imageNames')).toBe(false);
  const run = (request: ProvisionRequest, context: ProvisionContext, action: UpgradeAction) =>
    upgradeInstallation(
      {
        request,
        action,
        upgradeDirectory: join(e.outside, 'upgrade'),
        extras: [{ name: 'bootstrap.sqlite', path: e.extra }],
        ...e.upgradeInput,
      },
      context,
    );
  const recordedDigest = (await e.selector()).requestDigest as string;
  const renamed = { ...e.request, agentImage: released.agent, engineImage: released.engine };
  return { e, run, recordedDigest, renamed };
}

it('finds the set-up references on the images pinned now once the original images are pruned', async () => {
  const { e, run, recordedDigest, renamed } = await upgradedUnderSetupReferences();
  // The original images (agentId, engineId) are gone; the pinned ones still carry the set-up tags.
  const tagged = {
    ...e.context(),
    images: released,
    docker: tagsOnly(e, { [nextAgent]: [e.request.agentImage], [nextEngine]: ['other:tag', e.request.engineImage] }),
  };
  const request = await installedRequest(renamed, tagged);
  expect([request.agentImage, request.engineImage]).toEqual([e.request.agentImage, e.request.engineImage]);
  // The Compose gate compares exactly this digest.
  expect(digest(canonical(request))).toBe(recordedDigest);
  expect((await inspectReadyConfiguration(request, tagged)).upgrade).toBe('none');
  expect(await run(request, tagged, 'status')).toMatchObject({ status: 'activated' });
  // The next release's images: prepare records the set-up references in the selector.
  e.movePins('sha256:' + '1'.repeat(64));
  expect(await run(request, tagged, 'prepare')).toMatchObject({ status: 'awaiting_activation' });
  const recorded = { version: 1, recorded: { agent: e.request.agentImage, engine: e.request.engineImage } };
  expect((await e.selector()).imageNames).toEqual(recorded);
  expect(await run(request, tagged, 'activate')).toMatchObject({ status: 'activated' });
  expect((await e.selector()).imageNames).toEqual(recorded);
  // Later runs need no tag at all: the selector names the references.
  const untagged = { ...e.context(), images: released, docker: tagsOnly(e, {}) };
  const later = await installedRequest(renamed, untagged);
  expect(digest(canonical(later))).toBe(recordedDigest);
  expect((await inspectReadyConfiguration(later, untagged)).upgrade).toBe('none');
  expect(await run(later, untagged, 'prepare')).toMatchObject({ status: 'unchanged' });
});

it('still refuses with recovery_required when no image carries the set-up references', async () => {
  const { e, run, recordedDigest, renamed } = await upgradedUnderSetupReferences();
  const untagged = {
    ...e.context(),
    images: released,
    docker: tagsOnly(e, { [nextAgent]: [released.agent], [nextEngine]: [released.engine] }),
  };
  const request = await installedRequest(renamed, untagged);
  expect([request.agentImage, request.engineImage]).toEqual([released.agent, released.engine]);
  expect(digest(canonical(request))).not.toBe(recordedDigest);
  expect(await code(inspectReadyConfiguration(request, untagged))).toBe('recovery_required');
  e.movePins('sha256:' + '1'.repeat(64));
  expect(await code(run(request, untagged, 'prepare'))).toBe('recovery_required');
  expect(Object.hasOwn(await e.selector(), 'imageNames')).toBe(false);
});

it('leaves the selector without image references when an upgrade keeps them', async () => {
  const e = await setup();
  await prepared(e);
  expect(await e.run('activate')).toMatchObject({ status: 'activated' });
  expect(Object.hasOwn(await e.selector(), 'imageNames')).toBe(false);
});

it('records the release and refuses an installation from a release below the floor or above this one', async () => {
  const e = await setup();
  const { release, floor } = releaseIdentity;
  expect((await e.selector()).release).toBe(release);
  const rewrite = async (value: string | undefined) => {
    const { release: _release, ...rest } = await e.selector();
    void _release;
    await writeFile(configurationStatePath(e.root), JSON.stringify(value ? { ...rest, release: value } : rest));
  };
  e.movePins();
  await rewrite('1.9.0');
  const before = await snapshot(e.root);
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:release_not_supported');
  await expect(e.run('prepare')).rejects.toMatchObject({ installed: '1.9.0' });
  expect(await snapshot(e.root)).toEqual(before);
  await rewrite('99.0.0');
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:release_not_supported');
  expect(await e.run('status')).toMatchObject({ status: 'none' });
  // An installation from before releases were recorded is left to the schema checks.
  await rewrite(undefined);
  const result = await e.run('prepare');
  expect(result).toMatchObject({ status: 'awaiting_activation', releases: { from: null, to: release } });
  expect((await e.selector()).release).toBe(release);
  expect(releaseBlockers(floor)).toEqual([]);
});

it('upgrades an installation recorded at the floor release in one prepare', async () => {
  const e = await setup();
  const { release, floor } = releaseIdentity;
  const selector = await e.selector();
  await writeFile(configurationStatePath(e.root), JSON.stringify({ ...selector, release: floor }));
  e.movePins();
  const result = await e.run('prepare');
  expect(result).toMatchObject({ status: 'awaiting_activation', releases: { from: floor, to: release } });
  expect((await e.selector()).release).toBe(release);
});

it('completes an app activation at the next fenced start and refuses rollback after it', async () => {
  const e = await setup();
  const start = (home = e.outside) => settleFencedStart({ home, request: e.request, context: e.context() });
  expect(await code(start())).toBe('upgrade_blocked:upgrade_incomplete');
  const result = await prepared(e);
  expect(await start()).toBe('awaiting_activation');
  expect((await e.selector()).upgradeFence).toBe(result.operationId);
  const activatedAt = '2026-12-11T10:00:00.000Z';
  await writeUpgradeControl(e.installed.paths.backendData, {
    version: 1,
    drain: null,
    activations: [{ operationId: result.operationId!, activatedAt }],
  });
  expect(await code(e.run('rollback'))).toBe('upgrade_blocked:activated');
  expect(await start()).toBe('activated');
  expect((await e.selector()).upgradeFence).toBeUndefined();
  expect(await e.run('status')).toMatchObject({ status: 'activated', operationId: result.operationId });
  expect((await inspectReadyConfiguration(e.request, e.context())).upgrade).toBe('none');
});
