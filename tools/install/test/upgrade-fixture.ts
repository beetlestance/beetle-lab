import { beforeAll, afterAll, afterEach, vi } from 'vitest';
import { build } from 'tsup';
import { mkdtemp, rm, readFile, writeFile, readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fixture, agentId, engineId } from './fixtures.js';
import { provisionFreshInstallation } from '../index.js';
import { ProvisionError, UpgradeBlockedError } from '../types.js';
import { upgradeInstallation } from '../upgrade/index.js';
import type { UpgradeAction } from '../upgrade/index.js';
import { fakeCandidate, fastTiming } from './upgrade-candidate-fake.js';
import type { CandidateScript } from './upgrade-candidate-fake.js';
import { configurationStatePath } from '../src/configuration.js';
import { openMetadata } from '../../../app/src/adapters/outbound/sqlite/index.js';
import { loadAgentConfiguration } from '../../../agent/src/bootstrap/index.js';
import type { DockerRequest, DockerReply } from '../../../agent/src/backends/docker/index.js';
import type { ArtefactStoreSettings } from '../../../app/src/bootstrap/store-binding.js';

/** Shared offline-upgrade harness: a real fresh installation, a fake daemon and movable pins. */
export { agentId, engineId };
const f = fixture();
export let worker: URL;
let bundle: string;
const scratch: string[] = [];
beforeAll(async () => {
  bundle = await mkdtemp(join(tmpdir(), 'beetle-upgrade-worker-'));
  await build({
    entry: ['app/src/adapters/outbound/sqlite/worker.ts'],
    outDir: bundle,
    format: ['esm'],
    platform: 'node',
    target: 'node24',
    bundle: true,
    noExternal: [/.*/],
    shims: true,
    removeNodeProtocol: false,
    splitting: false,
    silent: true,
  });
  worker = pathToFileURL(join(bundle, 'worker.js'));
}, 20000);
afterAll(async () => {
  if (bundle) await rm(bundle, { recursive: true, force: true });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(scratch.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
export const nextEngine = 'sha256:' + 'e'.repeat(64);
export const nextAgent = 'sha256:' + 'd'.repeat(64);
/** The real test daemon with movable image IDs and scripted engine and agent containers. */
function fakeDaemon(real: { request(input: DockerRequest): Promise<DockerReply> }, agentContainer: string) {
  const state = { agentPin: agentId, enginePin: engineId, engines: [] as unknown[], agentState: 'exited' };
  const docker = {
    async request(input: DockerRequest): Promise<DockerReply> {
      if (input.path === `/v1.47/containers/${agentContainer}/json`)
        return { ok: true, status: 200, body: { Id: 'a'.repeat(64), State: { Status: state.agentState } } };
      if (input.path.startsWith('/v1.47/containers/json?')) return { ok: true, status: 200, body: state.engines };
      const reply = await real.request(input);
      if (input.path.startsWith('/v1.47/images/') && reply.ok) {
        const Id = input.path.includes('agent') ? state.agentPin : state.enginePin;
        return { ...reply, body: { ...(reply.body as Record<string, unknown>), Id } };
      }
      return reply;
    },
  };
  return { docker, state };
}
/** `stores`: provision bound to that S3 store (decision 044); its marker is written first. */
export async function setup(options: { stores?: ArtefactStoreSettings } = {}) {
  const e = await f.setup();
  const installed = await provisionFreshInstallation(
    e.request,
    options.stores ? { ...e.context, stores: options.stores } : e.context,
  );
  const record = JSON.parse(await readFile(installed.paths.installation, 'utf8'));
  const metadataPath = join(installed.paths.backendData, 'metadata.sqlite');
  const metadata = await openMetadata({ path: metadataPath, workerUrl: worker, installation: record, runtime: null });
  await metadata.close();
  await writeFile(join(installed.paths.backendData, 'history-canary'), 'keep', { mode: 0o600 });
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'beetle-upgrade-home-')));
  scratch.push(outside);
  const extra = join(outside, 'bootstrap.sqlite');
  await writeFile(extra, 'bootstrap-canary', { mode: 0o600 });
  const daemon = fakeDaemon(e.context.docker, e.request.agentContainer);
  const docker = daemon.docker;
  const context = () => ({ ...e.context, docker, backendWorkerUrl: worker, deadline: performance.now() + 30000 });
  const candidate: CandidateScript = { operations: [], starts: 0, stops: 0 };
  const selector = () => readFile(configurationStatePath(e.root), 'utf8').then((text) => JSON.parse(text));
  const expected = async () => ({ authority: (await selector()).authority, installationId: installed.installationId });
  const run = (action: UpgradeAction) =>
    upgradeInstallation(
      {
        request: e.request,
        action,
        upgradeDirectory: join(outside, 'upgrade'),
        extras: [{ name: 'bootstrap.sqlite', path: extra }],
        candidate: fakeCandidate(candidate, expected),
        healthTiming: fastTiming,
      },
      context(),
    );
  const loaded = async () => {
    const value = await loadAgentConfiguration({ BEETLE_AGENT_CONFIG_FILE: installed.paths.agent }, f.worker());
    try {
      return {
        agent: value.runtime.installation.agentImageId,
        engine: value.runtime.catalog.engines[0]!.profile.imageDigest,
      };
    } finally {
      await value.close();
    }
  };
  const userVersion = () => {
    const db = new DatabaseSync(metadataPath, { readOnly: true });
    try {
      return db.prepare('PRAGMA user_version').get()!.user_version;
    } finally {
      db.close();
    }
  };
  return {
    ...e,
    installed,
    metadataPath,
    outside,
    extra,
    context,
    run,
    loaded,
    userVersion,
    selector,
    candidate,
    upgradeInput: { candidate: fakeCandidate(candidate, expected), healthTiming: fastTiming },
    movePins(engine = nextEngine) {
      daemon.state.agentPin = nextAgent;
      daemon.state.enginePin = engine;
    },
    setEngines(value: unknown[]) {
      daemon.state.engines = value;
    },
    setAgentState(value: string) {
      daemon.state.agentState = value;
    },
  };
}
export type Setup = Awaited<ReturnType<typeof setup>>;
export async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof UpgradeBlockedError) return `upgrade_blocked:${error.items.join(',')}`;
    if (error instanceof ProvisionError) return error.code;
    throw error;
  }
  return 'resolved';
}
export async function snapshot(root: string, relative = ''): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    const path = join(relative, entry.name);
    if (entry.isDirectory()) Object.assign(result, await snapshot(root, path));
    else {
      const bytes = await readFile(join(root, path));
      // Read-only inspection may leave an empty WAL and its index; neither carries data. The
      // host record is written after a restore, on purpose; tests read it on its own.
      if (path.endsWith('-shm') || (path.endsWith('-wal') && bytes.length === 0)) continue;
      if (path === join('backend', 'upgrade-host.json')) continue;
      result[path] = bytes.toString('base64');
    }
  }
  return result;
}
export async function prepared(e: Setup) {
  e.movePins();
  return e.run('prepare');
}
