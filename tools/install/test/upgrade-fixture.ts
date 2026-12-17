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
import type { UpgradeAction, UpgradeInput } from '../upgrade/index.js';
import { fakeCandidate, fastTiming } from './upgrade-candidate-fake.js';
import type { CandidateScript } from './upgrade-candidate-fake.js';
import { configurationStatePath } from '../src/configuration.js';
import { openMetadata } from '../../../app/src/adapters/outbound/sqlite/index.js';
import { loadAgentConfiguration } from '../../../agent/src/bootstrap/index.js';
import type { DockerRequest, DockerReply } from '../../../agent/src/backends/docker/index.js';
import type { ArtefactStoreSettings } from '../../../app/src/bootstrap/store-binding.js';
import type { MetadataSetup } from '../types.js';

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
/** The agent container's inspection carries what a capacity change's cold proof reads too. */
function fakeDaemon(
  real: { request(input: DockerRequest): Promise<DockerReply> },
  agentContainer: string,
  agentConfig: string,
) {
  const state = { agentPin: agentId, enginePin: engineId, engines: [] as unknown[], agentState: 'exited' };
  const agentBody = () => {
    const running = state.agentState === 'running';
    return {
      Id: 'a'.repeat(64),
      Image: state.agentPin,
      State: { Status: state.agentState, Running: running, Restarting: false, Dead: false, Pid: running ? 123 : 0 },
      Config: { Env: [`BEETLE_AGENT_CONFIG_FILE=${agentConfig}`] },
    };
  };
  const docker = {
    async request(input: DockerRequest): Promise<DockerReply> {
      if (input.path === `/v1.47/containers/${agentContainer}/json`)
        return { ok: true, status: 200, body: agentBody() };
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
/** The backend's first open of local metadata, as a start would. */
async function migrateLocal(installation: string, path: string): Promise<void> {
  const record = JSON.parse(await readFile(installation, 'utf8'));
  const metadata = await openMetadata({ path, workerUrl: worker, installation: record, runtime: null });
  await metadata.close();
}
function userVersionOf(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('PRAGMA user_version').get()!.user_version;
  } finally {
    db.close();
  }
}
/**
 * `stores`: provision bound to that S3 store (decision 044); its marker is written first.
 * `metadata`: bound to that PostgreSQL database (plan P6), whose schema setup creates.
 */
export async function setup(options: { stores?: ArtefactStoreSettings; metadata?: MetadataSetup } = {}) {
  const e = await f.setup();
  const bound = {
    ...(options.stores ? { stores: options.stores } : {}),
    ...(options.metadata ? { metadata: options.metadata } : {}),
  };
  const installed = await provisionFreshInstallation(e.request, { ...e.context, ...bound });
  const metadataPath = join(installed.paths.backendData, 'metadata.sqlite');
  if (!options.metadata) await migrateLocal(installed.paths.installation, metadataPath);
  await writeFile(join(installed.paths.backendData, 'history-canary'), 'keep', { mode: 0o600 });
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'beetle-upgrade-home-')));
  scratch.push(outside);
  const extra = join(outside, 'bootstrap.sqlite');
  await writeFile(extra, 'bootstrap-canary', { mode: 0o600 });
  const daemon = fakeDaemon(e.context.docker, e.request.agentContainer, installed.paths.agent);
  const docker = daemon.docker;
  const context = () => ({
    ...e.context,
    ...bound,
    docker,
    backendWorkerUrl: worker,
    deadline: performance.now() + 30000,
  });
  const candidate: CandidateScript = { operations: [], starts: 0, stops: 0 };
  const selector = () => readFile(configurationStatePath(e.root), 'utf8').then((text) => JSON.parse(text));
  const expected = async () => ({ authority: (await selector()).authority, installationId: installed.installationId });
  const run = (action: UpgradeAction, more: Pick<UpgradeInput, 'metadataSeam'> = {}) =>
    upgradeInstallation(
      {
        request: e.request,
        action,
        upgradeDirectory: join(outside, 'upgrade'),
        extras: [{ name: 'bootstrap.sqlite', path: extra }],
        candidate: fakeCandidate(candidate, expected),
        healthTiming: fastTiming,
        ...more,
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
  const userVersion = () => userVersionOf(metadataPath);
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
