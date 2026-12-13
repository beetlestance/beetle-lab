import { expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { provisionFreshInstallation } from '../index.js';
import { installedRequest } from '../src/installed-request.js';
import { capture, canonical, digest } from '../src/capture.js';
import { readInstalled } from '../upgrade/apply.js';
import { BindingChangedError, ProvisionError } from '../types.js';
import type { ProvisionRequest } from '../types.js';
import { agentId, engineId, fixture } from './fixtures.js';
import { configurationStatePath } from '../src/configuration.js';
import { artefactStoreBinding, artefactStoreSettings } from '../../../app/src/bootstrap/store-binding.js';

const f = fixture();
const requestDigest = async (root: string) =>
  (JSON.parse(await readFile(join(root, 'installation.json'), 'utf8')) as { requestDigest: string }).requestDigest;
function changedDefaults(request: ProvisionRequest): ProvisionRequest {
  const values = request.installationValues;
  return {
    ...request,
    installationValues: {
      ...values,
      pool: { ...values.pool, freeSpaceReserveBytes: values.pool.freeSpaceReserveBytes + 4096 },
    },
    agentPolicy: { ...request.agentPolicy, controlReserve: { ...request.agentPolicy.controlReserve, cpuMillis: 750 } },
  };
}

it('returns the request unchanged before any installation exists', async () => {
  const e = await f.setup();
  expect(canonical(await installedRequest(e.request, e.context))).toBe(canonical(e.request));
});

it('keeps the installed settings and policy when this release ships different defaults', async () => {
  const e = await f.setup();
  await provisionFreshInstallation(e.request, e.context);
  const shipped = changedDefaults(e.request);
  expect(digest(canonical(shipped))).not.toBe(await requestDigest(e.root));
  const pinned = await installedRequest(shipped, e.context);
  expect(pinned.agentPolicy).toEqual(e.request.agentPolicy);
  expect(pinned.installationValues).toEqual(e.request.installationValues);
  expect(digest(canonical(pinned))).toBe(await requestDigest(e.root));
  const installed = await readInstalled(capture(pinned, e.context));
  expect(installed.evaluation.current).toBe(true);
  // Upgrade actions pass a 30-minute overall deadline; the rebuild still captures within 30 s steps.
  const upgrade = { ...e.context, deadline: performance.now() + 30 * 60_000 };
  expect(canonical(await installedRequest(shipped, upgrade))).toBe(canonical(pinned));
});

it('keeps the engine minimum a measured fresh install recorded when later runs use the unmeasured template', async () => {
  const e = await f.setup();
  const manifest = e.request.engine.manifest;
  const minimumBudget = { ...manifest.minimumBudget, cpuMillis: 250, memoryBytes: 67108864 };
  await provisionFreshInstallation(
    { ...e.request, engine: { ...e.request.engine, manifest: { ...manifest, minimumBudget } } },
    e.context,
  );
  const pinned = await installedRequest(e.request, e.context);
  expect(pinned.engine.manifest.minimumBudget).toEqual(minimumBudget);
  expect(digest(canonical(pinned))).toBe(await requestDigest(e.root));
  expect((await readInstalled(capture(pinned, e.context))).evaluation.current).toBe(true);
});

it('refuses changed recorded bindings by fixed name and still proves the rest by digest', async () => {
  const e = await f.setup();
  await provisionFreshInstallation(e.request, e.context);
  const renamed = { ...e.request, agentContainer: 'beetle-other-agent', targetNetwork: 'beetle-other-targets' };
  const refusal = await installedRequest(renamed, e.context).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(BindingChangedError);
  expect((refusal as BindingChangedError).items).toEqual(['agent_container', 'target_network']);
  // An unrecorded difference (the engine template) passes through and is left to the digest check.
  const engine = { ...e.request.engine, tmpfsBytes: e.request.engine.tmpfsBytes * 2 };
  const pinned = await installedRequest({ ...e.request, engine }, e.context);
  expect(digest(canonical(pinned))).not.toBe(await requestDigest(e.root));
  await expect(readInstalled(capture(pinned, e.context))).rejects.toMatchObject({ code: 'recovery_required' });
});

it('fails closed when a baseline configuration no longer matches its receipt digest', async () => {
  const e = await f.setup();
  const result = await provisionFreshInstallation(e.request, e.context);
  const agent = JSON.parse(await readFile(result.paths.agent, 'utf8')) as { configuration: { maxConcurrent: number } };
  agent.configuration.maxConcurrent += 1;
  await writeFile(result.paths.agent, JSON.stringify(agent), { mode: 0o600 });
  const refusal = await installedRequest(changedDefaults(e.request), e.context).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(ProvisionError);
  expect(refusal).not.toBeInstanceOf(BindingChangedError);
});

it('refuses a changed origin by fixed name unless `setup origin` recorded it (decision 032)', async () => {
  const e = await f.setup();
  await provisionFreshInstallation(e.request, e.context);
  const moved = { ...e.request, externalOrigin: 'https://lab.example.internal' };
  const refusal = await installedRequest(moved, e.context, e.request.externalOrigin).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(BindingChangedError);
  expect((refusal as BindingChangedError).items).toEqual(['external_origin']);
  // The unchanged origin, and installed defaults that differ, still pin as before.
  const pinned = await installedRequest(changedDefaults(e.request), e.context, e.request.externalOrigin);
  expect(digest(canonical(pinned))).toBe(await requestDigest(e.root));
});

// Decision 040: image references locate images; the pinned image IDs identify them.
const published = {
  agent: 'ghcr.io/example/beetle-lab-agent:1.1.0',
  engine: 'ghcr.io/example/beetle-lab-engine:1.1.0',
};
function tagged(
  e: Awaited<ReturnType<typeof f.setup>>,
  tags: Record<string, string[]>,
  digests: Record<string, string[]> = {},
) {
  return {
    ...e.context,
    images: published,
    docker: {
      async request(input: Parameters<typeof e.context.docker.request>[0]) {
        const id = /^\/v1\.47\/images\/(sha256%3A[a-f0-9]{64})\/json$/u.exec(input.path)?.[1];
        if (id)
          return {
            ok: true as const,
            status: 200,
            body: {
              Id: decodeURIComponent(id),
              RepoTags: tags[decodeURIComponent(id)] ?? [],
              RepoDigests: digests[decodeURIComponent(id)] ?? [],
            },
          };
        return e.context.docker.request(input);
      },
    },
  };
}
const renamed = (request: ProvisionRequest) => ({
  ...request,
  agentImage: published.agent,
  engineImage: published.engine,
});

it('rebuilds the recorded image references from the tags Docker still holds for the pinned images', async () => {
  const e = await f.setup();
  await provisionFreshInstallation(e.request, e.context);
  const context = tagged(e, {
    [agentId]: [published.agent, 'synthetic-agent:v1'],
    [engineId]: ['synthetic-engine:v1', published.engine],
  });
  const pinned = await installedRequest(renamed(e.request), context);
  expect([pinned.agentImage, pinned.engineImage]).toEqual(['synthetic-agent:v1', 'synthetic-engine:v1']);
  expect(digest(canonical(pinned))).toBe(await requestDigest(e.root));
  // The run still inspects the references it was given.
  e.calls.length = 0;
  expect((await readInstalled(capture(pinned, context))).evaluation.current).toBe(true);
  expect(e.calls.map((call) => call.path)).toContain(`/v1.47/images/${encodeURIComponent(published.agent)}/json`);
});

it('finds the recorded reference of an image pulled by digest, which carries no tag', async () => {
  const e = await f.setup();
  await provisionFreshInstallation(e.request, e.context);
  const context = tagged(
    e,
    { [agentId]: [], [engineId]: [] },
    { [agentId]: [e.request.agentImage], [engineId]: [e.request.engineImage] },
  );
  const pinned = await installedRequest(renamed(e.request), context);
  expect([pinned.agentImage, pinned.engineImage]).toEqual([e.request.agentImage, e.request.engineImage]);
  expect(digest(canonical(pinned))).toBe(await requestDigest(e.root));
});

it('keeps refusing with recovery_required when no held tag reproduces the recorded digest', async () => {
  const e = await f.setup();
  await provisionFreshInstallation(e.request, e.context);
  const context = tagged(e, { [agentId]: [published.agent], [engineId]: [published.engine, 'synthetic-engine:v2'] });
  const pinned = await installedRequest(renamed(e.request), context);
  expect(pinned.agentImage).toBe(published.agent);
  await expect(readInstalled(capture(pinned, context))).rejects.toMatchObject({ code: 'recovery_required' });
});

it('refuses inspection references for other roles than the request has', async () => {
  const e = await f.setup();
  expect(() =>
    capture(e.request, { ...e.context, images: { ...published, export: 'ghcr.io/example/export:1.1.0' } }),
  ).toThrow(expect.objectContaining({ code: 'invalid_input' }) as Error);
  expect(capture(e.request, { ...e.context, images: published }).context.images).toEqual(published);
});

// Decision 044: the BEETLE_S3_* settings must name the artefact store the selector recorded.
it('refuses S3 settings for a local installation, and a dropped or changed binding, as `artefact_store`', async () => {
  const e = await f.setup();
  const result = await provisionFreshInstallation(e.request, e.context);
  const settings = artefactStoreSettings({ BEETLE_S3_BUCKET: 'beetle-artefacts', BEETLE_S3_REGION: 'eu-west-1' })!;
  const refusal = async (stores: typeof settings | null) =>
    installedRequest(e.request, { ...e.context, stores }).catch((error: unknown) => error);
  expect(await refusal(settings)).toMatchObject({ items: ['artefact_store'], cause: { reason: 'not_moved' } });
  expect(canonical(await installedRequest(e.request, { ...e.context, stores: null }))).toBe(canonical(e.request));

  const path = configurationStatePath(e.root);
  const selector = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  const bound = { ...selector, stores: artefactStoreBinding(settings, result.installationId) };
  await writeFile(path, JSON.stringify(bound));
  expect(canonical(await installedRequest(e.request, { ...e.context, stores: settings }))).toBe(canonical(e.request));
  for (const stores of [null, { ...settings, region: null }, { ...settings, bucket: 'other-bucket' }]) {
    const error = await refusal(stores);
    expect(error).toBeInstanceOf(BindingChangedError);
    expect(error).toMatchObject({ items: ['artefact_store'], cause: { reason: 'changed' } });
  }
  // Only a version 2 selector may carry a binding, and only for its own installation.
  await writeFile(path, JSON.stringify({ ...bound, version: 1 }));
  expect(await refusal(settings)).toMatchObject({ code: 'recovery_required' });
  const foreign = artefactStoreBinding(settings, '00000000-0000-4000-8000-000000000000');
  await writeFile(path, JSON.stringify({ ...selector, stores: foreign }));
  expect(await refusal(settings)).toMatchObject({ code: 'recovery_required' });
});
