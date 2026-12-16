/**
 * Upgrade qualification: install the previous release from its published Compose file, run a
 * suite, then upgrade to the candidate images with `setup upgrade` (which health-checks the
 * candidate behind the fence before awaiting activation), roll it back and start the previous
 * release again with its own file and no edits (the command `restore` names), run that release's
 * own `setup upgrade status`, `setup upgrade` and `setup origin` (restored-setup.ts), prepare once more,
 * check the fenced release, activate it in the app and run again. Accepts the six candidate images like smoke.ts and
 * BEETLE_UPGRADE_FROM_COMPOSE, the absolute path of the previous release's docker-compose.yml. Then the same pass
 * again from the release floor (decision 043), whose Compose file it downloads, unless that is the same release.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { beetle } from '../../../../package.json';
import type { Run, SuiteRevision } from '@beetle/contracts/api';
import { fixture } from './fixture.js';
import type { Fixture } from './fixture.js';
import { composeProcesses } from './process.js';
import { automaticClient } from './public.js';
import { captureContainers, cleanup, failureText, writeFailureEvidence } from './evidence.js';
import { nativeFailure } from './failure.js';
import { saveRevision, value, finished } from '../public-api.js';
import { restoredSetup, runSetup } from './restored-setup.js';
import type { SetupReply } from './restored-setup.js';
import { settleReleases } from '../copy-release/settle.js';
import { acceptReleased } from '../copy-release/values.js';
import { acceptReconciled, reconcileRestored } from '../copy-release/reconcile.js';

type Client = Awaited<ReturnType<typeof automaticClient>>;
type Saved = Awaited<ReturnType<typeof saveRevision>>;

/** The client of the stack now serving in the current pass, for status evidence when a phase fails. */
let serving: Client | undefined;
const previousCompose = process.env.BEETLE_UPGRADE_FROM_COMPOSE ?? '';
assert(isAbsolute(previousCompose), 'BEETLE_UPGRADE_FROM_COMPOSE must be an absolute path');
await upgradeFrom(previousCompose, 'latest');
// Decision 043: the candidate also upgrades straight from its floor, when that is another release.
const floorCompose = await floorFile(previousCompose);
if (floorCompose) await upgradeFrom(floorCompose, 'floor');
else console.log(JSON.stringify({ state: 'floor-skipped', floor: beetle.upgradesFrom }));

/**
 * One whole pass from the release whose Compose file is `from`: install it, run, prepare and
 * roll back to it, prepare again, check the fenced candidate, activate in the app and run.
 */
async function upgradeFrom(from: string, source: 'latest' | 'floor'): Promise<void> {
  const f = await fixture(process.argv.slice(2));
  const previous = await previousStack(f, from);
  const state: PassState = {};
  serving = undefined;
  const evidence: Record<string, unknown> = {
    source,
    status: 'running',
    phase: 'startup',
    revision: f.revision,
    architecture: f.architecture,
    candidateImageIds: f.imageIds,
    limits: ['One run before and after; no export, upload or retention traffic crosses the upgrade.'],
  };
  console.log(JSON.stringify({ state: 'started', root: f.root, project: f.project, origin: f.origin }));
  try {
    await previousThenRollback(f, previous, evidence, state);
  } catch (error) {
    evidence.status = 'failed';
    evidence.diagnosis = nativeFailure(error);
    evidence.at = upgradeSite(error);
    Object.assign(evidence, failureText(error));
    await writeFailureEvidence(f, {
      script: 'upgrade',
      source,
      phase: evidence.phase,
      diagnosis: evidence.diagnosis,
      ...failureText(error),
      ...(await servingStatus(serving)),
    });
    process.exitCode = 1;
  } finally {
    try {
      // Both stacks share one project: capture before the previous file's `down` removes them.
      const captured = await captureContainers(f);
      previous.compose('down');
      Object.assign(evidence, await cleanup(f, state.installation, captured), { cleanupVerified: true });
    } catch (error) {
      evidence.cleanupVerified = false;
      evidence.cleanupFailure = error instanceof Error ? error.message : 'Unknown cleanup failure';
      evidence.status = 'failed';
      process.exitCode = 1;
    }
    await writeFile(
      join(f.root, source === 'latest' ? 'upgrade-evidence.json' : 'upgrade-floor-evidence.json'),
      JSON.stringify(evidence, null, 2),
      { mode: 0o600 },
    );
    const { status, phase, diagnosis, at } = evidence;
    console.log(JSON.stringify({ status, phase, diagnosis, at, root: f.root }));
  }
}

/** Upgrade and installation status as the serving backend reports them, for failure evidence. */
async function servingStatus(client: Client | undefined): Promise<Record<string, unknown>> {
  if (!client) return { status: null };
  const read = async <T>(
    call: (signal: AbortSignal) => Promise<{ ok: true; value: T } | { ok: false; error: unknown }>,
  ) => {
    try {
      const result = await call(AbortSignal.timeout(5000));
      return result.ok ? result.value : { refused: result.error };
    } catch (error) {
      return { unavailable: error instanceof Error ? error.name : 'unknown' };
    }
  };
  return {
    upgradeStatus: await read((signal) => client.api.getUpgradeStatus({ signal })),
    installationStatus: await read((signal) => client.api.getInstallationStatus({ signal })),
  };
}

/** Only this file's name and the numeric location of the first upgrade.ts frame leave the stack. */
function upgradeSite(error: unknown) {
  const match =
    error instanceof Error ? /compose\/upgrade\.(?:ts|js):(\d{1,4}):(\d{1,4})\b/.exec(error.stack ?? '') : null;
  return match ? { file: 'upgrade', line: Number(match[1]), column: Number(match[2]) } : null;
}

interface PassState {
  installation?: string;
}
type Stack = Awaited<ReturnType<typeof previousStack>>;
/** The source release with one run, then a prepare rolled back to it and started again. */
async function previousThenRollback(f: Fixture, previous: Stack, evidence: Record<string, unknown>, state: PassState) {
  evidence.phase = 'previous-pull';
  previous.pull();
  evidence.phase = 'previous-up';
  previous.compose('up', '-d', '--no-build');
  const before = await automaticClient(f.origin);
  serving = before;
  state.installation = before.installation.id;
  const installation = state.installation;
  evidence.phase = 'previous-run';
  const saved = await saveRevision(before.api, { offer: { config: await config() } });
  const first = await oneRun(before, saved);
  assert.equal(first.outcome, 'passed');
  previous.compose('down');

  evidence.phase = 'rollback';
  const rolledBack = await rollbackToPrevious(f, previous, installation, first);
  evidence.rollback = rolledBack;
  await candidateActivated(f, evidence, { installation, first, saved, rolledBack });
}
/** Prepare again, check the fenced candidate, activate it in the app, run, and let setup complete it. */
async function candidateActivated(
  f: Fixture,
  evidence: Record<string, unknown>,
  {
    installation,
    first,
    saved,
    rolledBack,
  }: { installation: string; first: Run; saved: Saved; rolledBack: { operationId: string | undefined } },
) {
  evidence.phase = 'prepare';
  const prepared = setup(f, 'upgrade');
  assert.equal(prepared.status, 'awaiting_activation');
  assert(prepared.operationId);
  assert.notEqual(prepared.operationId, rolledBack.operationId);

  evidence.phase = 'fenced';
  f.compose('up', '-d', '--no-build');
  const fenced = await automaticClient(f.origin);
  serving = fenced;
  assert.equal(fenced.installation.id, installation);
  const status = value(await fenced.api.getUpgradeStatus());
  assert.equal(status.phase, 'fenced');
  assert.equal(status.operationId, prepared.operationId);
  // prepare started the candidate behind the fence and checked it before awaiting activation.
  assert.equal(status.host?.operationId, prepared.operationId);
  assert.equal(status.host.state, 'awaiting_activation');
  assert.equal(status.host.health?.result, 'passed');
  evidence.health = status.host.health;
  assert.equal(value(await fenced.api.getRun({ params: runParams(first) })).id, first.id);
  await refusedWhileFenced(fenced, saved);

  evidence.phase = 'activate-in-app';
  const activated = value(
    await fenced.api.activateUpgrade({ body: { scope: { kind: 'installation' }, operationId: prepared.operationId } }),
  );
  assert.equal(activated.phase, 'activated');
  const second = await oneRun(fenced, saved);
  assert.equal(second.outcome, 'passed');

  evidence.phase = 'host-completes-activation';
  f.compose('down');
  f.compose('up', '-d', '--no-build');
  const settled = await automaticClient(f.origin);
  serving = settled;
  const after = value(await settled.api.getUpgradeStatus());
  assert.equal(after.phase, 'open');
  assert.equal(after.host?.state, 'activated');
  assert.equal(setup(f, 'upgrade', 'status').status, 'activated');
  // Decision 057: the run finished before the upgrade is released too, by the same scanner. The
  // rollback renumbered its task folder, so after the first requests it needs the operator's
  // offline reconcile (decision 030) before cleanup accepts it.
  evidence.phase = 'copy-release';
  const attempts = [first.activeAttemptId, second.activeAttemptId];
  const requested = await settleReleases(f, installation, attempts, { rounds: 1, intervalMs: 20000 });
  evidence.phase = 'reconcile-restored';
  const reconciled = reconcileRestored(f);
  acceptReconciled(reconciled, first.activeAttemptId);
  evidence.phase = 'copy-release';
  const released = await settleReleases(f, installation, attempts);
  evidence.copyRelease = { reads: requested.reads + released.reads, reconciled, facts: released.facts };
  released.facts.forEach(acceptReleased);
  Object.assign(evidence, {
    status: 'passed',
    phase: 'cleanup',
    installationId: installation,
    operationId: prepared.operationId,
    runs: [first.id, second.id],
  });
}

/**
 * The floor release's published Compose file (`beetle.upgradesFrom`), or null when the pass
 * from the latest release already covers it (the same file) or the run opts out with
 * BEETLE_UPGRADE_FLOOR=skip. BEETLE_UPGRADE_FLOOR_COMPOSE names a local copy instead.
 */
async function floorFile(latest: string): Promise<string | null> {
  if (process.env.BEETLE_UPGRADE_FLOOR === 'skip') return null;
  const local = process.env.BEETLE_UPGRADE_FLOOR_COMPOSE;
  let bytes: Buffer;
  if (local) {
    assert(isAbsolute(local), 'BEETLE_UPGRADE_FLOOR_COMPOSE must be an absolute path');
    bytes = await readFile(local);
  } else {
    const url = `https://github.com/beetlestance/beetle-lab/releases/download/v${beetle.upgradesFrom}/docker-compose.yml`;
    const reply = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    assert(reply.ok, `the floor release ${beetle.upgradesFrom} has no published Compose file (${reply.status})`);
    bytes = Buffer.from(await reply.arrayBuffer());
  }
  if (bytes.equals(await readFile(latest))) return null;
  const directory = await mkdtemp(join(tmpdir(), 'beetle-floor-release-'));
  const path = join(directory, 'docker-compose.yml');
  await writeFile(path, bytes, { mode: 0o600 });
  return path;
}

/** The same project, home and port as the candidate, served by the previous release's own file. */
async function previousStack(f: Fixture, file: string) {
  const envFile = join(f.root, 'previous.env');
  const variables = { BEETLE_HOME: f.home, BEETLE_INSTANCE: f.instance, BEETLE_PORT: new URL(f.origin).port };
  await writeFile(
    envFile,
    Object.entries({ ...variables, COMPOSE_PARALLEL_LIMIT: '1' })
      .map(([key, entry]) => `${key}='${entry}'`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
  const args = ['compose', '--project-name', f.project, '--env-file', envFile, '--file', file];
  const withTarget = [...args, '--file', join(f.root, 'target.json')];
  const { compose, composeWithin } = composeProcesses(f.context, withTarget, f.root);
  // Pulling six images exceeds the 60 s Compose step limit; give it its own bound.
  const pull = () => {
    const environment: NodeJS.ProcessEnv = { ...process.env, DOCKER_API_VERSION: '1.47' };
    delete environment.DOCKER_HOST;
    delete environment.DOCKER_CONTEXT;
    execFileSync('docker', ['--context', f.context, ...args, 'pull', '--quiet'], {
      env: environment,
      timeout: 600_000,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  };
  return { compose, composeWithin, pull };
}

/**
 * Prepare, roll back before activation, then start the previous release from its own Compose
 * file with no build and no edits: the restored pins must select exactly its images, and it
 * serves the same installation and the run from before. Then, stopped, its own setup must still
 * read the upgrade and origin directories (restored-setup.ts).
 */
async function rollbackToPrevious(
  f: Fixture,
  stack: Awaited<ReturnType<typeof previousStack>>,
  installationId: string,
  run: Run,
) {
  const first = setup(f, 'upgrade');
  assert.equal(first.status, 'awaiting_activation');
  assert(first.operationId);
  const rolled = setup(f, 'upgrade', 'rollback');
  assert.equal(rolled.status, 'rolled_back');
  assert.equal(rolled.operationId, first.operationId);
  assert.equal(rolled.restore, 'docker compose -f docker-compose.previous.yml up -d --no-build');
  stack.compose('up', '-d', '--no-build');
  const restored = await automaticClient(f.origin);
  serving = restored;
  assert.equal(restored.installation.id, installationId);
  assert.equal(value(await restored.api.getRun({ params: runParams(run) })).id, run.id);
  stack.compose('down');
  const setupAfter = restoredSetup(stack.composeWithin, f.origin, first.operationId);
  return { operationId: first.operationId, restore: rolled.restore, previousServed: true, setupAfter };
}

function setup(f: Fixture, ...command: string[]): SetupReply {
  // Prepare backs up, migrates and health-checks the candidate (up to 120 s) in one step.
  return runSetup(f.composeWithin, [], ...command);
}

async function config(): Promise<SuiteRevision['config']> {
  const source = JSON.parse(
    await readFile('contracts/fixtures/api/valid/suite-revision.json', 'utf8'),
  ) as SuiteRevision;
  const config = source.config;
  config.target = 'http://target:8080';
  config.secrets = [];
  config.requests = [
    {
      id: 'get',
      name: 'Owned request',
      method: 'GET',
      path: '/work',
      query: {},
      headers: {},
      assertions: [{ id: 'required', required: true, kind: 'statusEq', value: 200 }],
    },
  ];
  config.readiness = {
    path: '/ready',
    attempts: 1,
    intervalMs: 0,
    timeoutMs: 1000,
    wallBudgetMs: 1000,
    expectedStatus: 200,
    assertions: [],
  };
  return config;
}

function runBody(client: Client, saved: Saved) {
  return {
    scope: saved.scope,
    requestId: randomUUID(),
    revisionId: saved.revision.id,
    engineProfile: 'k6-local',
    budget: client.installation.values.runDefaults.budget,
    executionPolicy: { mode: 'parallel' as const, preferIdle: false },
  };
}

async function oneRun(client: Client, saved: Saved): Promise<Run> {
  const queued = value(await client.api.createRun({ params: saved.params, body: runBody(client, saved) }));
  return (await finished(client.api, queued, 200)).run;
}

async function refusedWhileFenced(client: Client, saved: Saved): Promise<void> {
  const refused = await client.api.createRun({ params: saved.params, body: runBody(client, saved) });
  assert(!refused.ok, 'a run was accepted under the upgrade fence');
  assert.equal(refused.error.status, 503);
  assert.equal(refused.error.protocol?.code, 'upgrade_pending');
}

function runParams(run: Run) {
  return { organizationId: run.scope.organizationId, workspaceId: run.scope.workspaceId, runId: run.id };
}
