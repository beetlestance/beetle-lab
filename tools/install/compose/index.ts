import { settleSetup } from './settlement.js';
import type { ProvisionRequest, ProvisionContext } from '../types.js';
import {
  BindingChangedError,
  ImagePullError,
  InsufficientSpaceError,
  MoveBlockedError,
  OriginBlockedError,
  UpgradeBlockedError,
} from '../types.js';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { join, resolve } from 'node:path';
import { lstat } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { enterContainerIdentity } from '../../../agent/src/bootstrap/index.js';
import { UnixDockerTransport } from '../../../agent/src/backends/docker/index.js';
import { provisionFreshInstallation, inspectReadyConfiguration, ProvisionError } from '../index.js';
import { upgradeInstallation } from '../upgrade/index.js';
import { settleFencedStart } from './fenced-start.js';
import { explainUpgradeRequired, restoreHint, RETRY_VARIABLE, RolledBackError } from './previous.js';
import { rolledBackHint, withRestore } from './previous.js';
import { MIGRATE, migrateOnStart, migrateOnStartOr } from './migrate-on-start.js';
import type { CandidateFactory, UpgradeAction } from '../upgrade/index.js';
import { composeCandidate } from '../upgrade/candidate.js';
import { canonical, digest, check } from '../src/capture.js';
import { ComposeHome } from './home.js';
import { ComposeGate } from './gate.js';
import { composeImages, composeOptions, composeStores } from './options.js';
import { pullComposeImages } from './images.js';
import { composeOidcEnvironment } from './oidc.js';
import { StoreBindingError, storeBindingHints } from '../../../app/src/bootstrap/store-binding.js';
import { createStarterRequest } from '../starter.js';
import { measureDaemon } from '../capacity/share.js';
import { installedRequest } from '../src/installed-request.js';
import { changeOrigin, originArguments } from './origin.js';
import type { OriginArguments } from './origin.js';
import {
  assertMoveSettled,
  assertNoHostData,
  moveArguments,
  moveInstallationData,
  projectMoveFact,
} from '../move/index.js';
import type { MoveArguments } from '../move/index.js';
import { checkStorage, storageResult } from '../src/storage.js';
import { storeMoveArguments } from '../store-move/index.js';
import type { StoreMoveArguments } from '../store-move/index.js';
import { moveStore, settleStoreMove } from './store-move.js';
import { composeMetadata, metadataHint, reportMetadataStore } from './metadata.js';
import { releaseIdentity } from '../src/release.js';
const DOCKER_SOCKET = '/var/run/docker.sock';
const UPGRADE_DEADLINE_MS = 30 * 60_000;
/** `[]` is ordinary setup; `['upgrade', action?]` is the offline upgrade; `['origin', …]` see origin.ts. */
export function setupAction(args: readonly string[]): UpgradeAction | undefined {
  if (args.length === 0 || ['origin', 'move-data', 'store'].includes(args[0]!) || storageArguments(args))
    return undefined;
  const actions: readonly UpgradeAction[] = ['prepare', 'status', 'activate', 'rollback'];
  const action = (args[1] ?? 'prepare') as UpgradeAction;
  if (args[0] !== 'upgrade' || args.length > 2 || !actions.includes(action)) throw new ProvisionError('invalid_input');
  return action;
}
const bindingHint =
  'Setup values differ from the installation: use its original BEETLE_INSTANCE and BEETLE_HOME, or set up a new installation in another folder.\n';
const originHint =
  'BEETLE_ORIGIN differs from the address this installation serves. Use that address, or change it with `setup origin` (see the private-network guide).\n';
const moveHint =
  'Installation data now lives in a Docker volume. Stop the services, then copy this installation into it once with `docker compose run --rm setup move-data --operation-id <new uuid>`. See the upgrade guide.\n';
const storeMoveHint =
  'A store move has not finished: rerun `docker compose run --rm --no-deps setup store move artefacts` (or `metadata`) with the same --to and --operation-id.\n';
const networkHint =
  'An address or bind on another host needs BEETLE_ACCESS=network and an https:// BEETLE_ORIGIN. See the self-hosting guide.\n';
const inPlaceHint =
  'If `setup upgrade status` reports `metadataRollback: operator_backup`, the metadata database was migrated in place: restore your database backup before you start the previous release.\n';
const hints: Partial<Record<string, string>> = {
  network_access_required: networkHint,
  move_required: moveHint,
  store_move_required: storeMoveHint,
  upgrade_required: 'Images moved: stop services, then run `docker compose run --rm setup upgrade`.\n',
};
const blockedHints: Partial<Record<string, string>> = {
  upgrade_incomplete: 'The upgrade has not finished preparing: run `docker compose run --rm setup upgrade` again.\n',
  health_check: `The new version failed its check and was rolled back. ${restoreHint}${inPlaceHint}`,
  recovery_required:
    'A step failed with no way back: `setup upgrade status` names it. Fix the cause, then run that step again.\n',
  store_unreachable:
    'A store did not answer, and the new version cannot serve without it. Set the recorded BEETLE_S3_* or BEETLE_DATABASE_* settings in .env and credentials, make sure the store is up, then run `setup upgrade` again. Nothing was changed.\n',
  insufficient_space:
    "The data volume cannot hold the upgrade's safe copy of the data root. Free space (earlier upgrades' `upgrade/<operation>/` folders are yours to remove) or grow the volume, then run `setup upgrade` again. Nothing was changed.\n",
};
const gib = (bytes: number) => (bytes / 1024 ** 3).toFixed(2);
function reportUpgradeBlocked(error: UpgradeBlockedError): void {
  process.stderr.write(`upgrade_blocked ${error.items.join(',')}\n`);
  for (const item of error.items) if (blockedHints[item]) process.stderr.write(blockedHints[item]);
  if (error instanceof InsufficientSpaceError)
    process.stderr.write(`Needs ${gib(error.requiredBytes)} GiB free; ${gib(error.freeBytes)} GiB available.\n`);
  if (error.items.includes('release_not_supported'))
    process.stderr.write(
      `Installed ${error.installed ?? 'an unrecorded release'}; this release (${releaseIdentity.release}) upgrades from ${releaseIdentity.floor} or later. Upgrade to ${releaseIdentity.floor} or later first.\n`,
    );
}
/** Decision 044: the fixed hint of a store-binding refusal, which never repeats a setting. */
function storeHint(error: ProvisionError): string | undefined {
  return error.cause instanceof StoreBindingError ? storeBindingHints[error.cause.reason] : metadataHint(error);
}
function reportBindingChanged(error: BindingChangedError): void {
  process.stderr.write(`binding_changed ${error.items.join(',')}\n`);
  process.stderr.write(storeHint(error) ?? (error.items.includes('external_origin') ? originHint : bindingHint));
}
/** The hint after the code line; a `binding_changed` refusal has already printed its own. */
function trailingHint(error: unknown): string | undefined {
  if (error instanceof RolledBackError) return rolledBackHint(error);
  if (!(error instanceof ProvisionError) || error instanceof BindingChangedError) return undefined;
  if (error instanceof ImagePullError) return `${error.message}\n`;
  return storeHint(error) ?? hints[error.code];
}
function report(error: unknown): void {
  if (error instanceof UpgradeBlockedError) reportUpgradeBlocked(error);
  else if (error instanceof OriginBlockedError) process.stderr.write(`origin_blocked ${error.items.join(',')}\n`);
  else if (error instanceof MoveBlockedError) process.stderr.write(`move_blocked ${error.items.join(',')}\n`);
  else if (error instanceof BindingChangedError) reportBindingChanged(error);
  else process.stderr.write((error instanceof ProvisionError ? error.code : 'invalid_input') + '\n');
  const hint = trailingHint(error);
  if (hint) process.stderr.write(hint);
}
/**
 * Decision 071: ordinary setup may migrate on start, so every run but the storage check may take as
 * long as an upgrade; its configuration steps still get 30 s each (the setup context).
 */
function runDeadline<T extends { deadline: number }>(args: readonly string[], operation: T): T {
  return args[0] === 'check-storage' ? operation : { ...operation, deadline: performance.now() + UPGRADE_DEADLINE_MS };
}
/** Default Compose packaging only; advanced provisioner and serving startup stay separate. */
export async function runComposeSetup(
  environment: Readonly<Record<string, string | undefined>>,
  args: readonly string[] = [],
): Promise<number> {
  process.umask(0o077);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  let home: ComposeHome | undefined;
  let gate: ComposeGate | undefined;
  let success = false;
  let result: { status: string } | undefined;
  let operation = { signal: controller.signal, deadline: performance.now() + 30000 };
  try {
    const action = setupAction(args);
    const origin = originArguments(args);
    const move = moveArguments(args);
    const storeMove = storeMoveArguments(args);
    const long = [action, move, storeMove].some(Boolean);
    operation = runDeadline(args, operation);
    const options = composeOptions(environment);
    // Decision 058: the upgrade's candidate backend (explicit or on start) needs the OIDC settings.
    const oidc = args[0] === 'check-storage' ? [] : await composeOidcEnvironment(environment);
    const captured = {
      ...options,
      storeEnvironment: [...options.storeEnvironment, ...oidc],
      retryUpgrade: environment[RETRY_VARIABLE],
    };
    if (storageArguments(args)) result = await checkStorageCommand(captured.home, operation);
    else {
      const docker = new UnixDockerTransport(DOCKER_SOCKET);
      // First: a failed download must leave a fresh volume as it was, and the steps' own 30 s start later.
      await pullComposeImages(captured, action, { docker, socketPath: DOCKER_SOCKET, signal: operation.signal });
      home = new ComposeHome(captured.home, { uid: 1000, gid: 1000 }, operation);
      await home.prepare();
      enterContainerIdentity();
      const context = {
        ...operation,
        deadline: long ? operation.deadline : performance.now() + 30000,
        docker,
        agentWorkerUrl: new URL('./agent-worker.js', import.meta.url),
        backendWorkerUrl: new URL('./backend-worker.js', import.meta.url),
        // Decision 040: inspect the references in .env; the request keeps the recorded ones.
        images: composeImages(captured.options),
        stores: composeStores(environment),
        // Plan P6: BEETLE_DATABASE_*; secrets are read from their files only when setup connects.
        metadata: composeMetadata(environment, new URL('./backend-worker.js', import.meta.url)),
      };
      result = move
        ? await moveData(captured, context, move)
        : await setupHome({ home, captured, context, action, origin, storeMove, own: (owned) => (gate = owned) });
      check(operation);
      await gate?.assertPin();
    }
    success = true;
  } catch (error) {
    report(error);
  } finally {
    success = await settleSetup({ home, gate, success, operation });
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
  if (success && result) {
    process.stdout.write(JSON.stringify(result) + '\n');
    return 0;
  }
  return 1;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  process.exitCode = await runComposeSetup(process.env, process.argv.slice(2));

type Captured = ReturnType<typeof composeOptions> & { readonly retryUpgrade: string | undefined };
/** Ordinary setup, `upgrade`, `origin` and `store move`: the home is adopted and the configuration gate held. */
async function setupHome(input: {
  home: ComposeHome;
  captured: Captured;
  context: ProvisionContext;
  action: UpgradeAction | undefined;
  origin: OriginArguments | undefined;
  storeMove: StoreMoveArguments | undefined;
  own: (gate: ComposeGate) => void;
}) {
  const { home, captured, context, action, origin, storeMove } = input;
  const fresh = await home.adopt();
  await settleHome(fresh, captured, storeMove);
  // Warn-only storage probe on the data volume, once the volume is known to be this installation's.
  if (!origin && !action && !storeMove)
    await checkStorage({ parent: join(captured.home, 'maintenance'), operation: context });
  const request = await composeRequest(fresh, captured, context, origin, storeMove);
  const gate = new ComposeGate(home, { uid: 1000, gid: 1000 });
  input.own(gate);
  await gate.open(fresh, digest(canonical(request)));
  const owned = { fresh, home, gate, request, context };
  if (storeMove) return await moveStore({ ...owned, home: captured.home, move: storeMove });
  return origin
    ? await changeOrigin({ ...owned, home: captured.home, origin, to: captured.options.externalOrigin })
    : action
      ? await upgrade({
          ...owned,
          home: captured.home,
          action,
          access: captured.access,
          backendImage: captured.backendImage,
          storeEnvironment: captured.storeEnvironment,
        })
      : await initialize({
          ...owned,
          homePath: captured.home,
          retryUpgrade: captured.retryUpgrade,
          upgradeOnStart: (installed) =>
            upgrade({
              ...owned,
              context: { ...context, deadline: performance.now() + UPGRADE_DEADLINE_MS },
              home: captured.home,
              action: installed,
              access: captured.access,
              backendImage: captured.backendImage,
              storeEnvironment: captured.storeEnvironment,
            }),
        });
}
/**
 * Decision 037: a fresh volume never starts over a pre-volume host folder or a half move.
 * Decision 049: nothing but the move itself runs over an artefact move that has not switched.
 */
async function settleHome(fresh: boolean, captured: Captured, storeMove: StoreMoveArguments | undefined) {
  if (fresh) {
    if (storeMove) throw new ProvisionError('invalid_input');
    return assertNoHostData(captured.hostHome);
  }
  await assertMoveSettled(captured.home);
  await projectMoveFact(captured.home);
  await settleStoreMove(captured.home, storeMove?.store);
}
/** `['check-storage']` measures the data volume only; anything after it is invalid. */
export function storageArguments(args: readonly string[]): boolean {
  if (args[0] !== 'check-storage') return false;
  if (args.length !== 1) throw new ProvisionError('invalid_input');
  return true;
}
/**
 * `setup check-storage`: the same probe as ordinary setup, without adopting the home or its gate.
 * An installed home is probed as the runtime identity under `maintenance/`; a volume setup has not
 * prepared yet stays untouched apart from a temporary directory that the probe removes.
 */
const ownedBy = (info: BigIntStats, id: bigint, mode: bigint) =>
  info.uid === id && info.gid === id && (info.mode & 0o777n) === mode;
async function checkStorageCommand(home: string, operation: { signal: AbortSignal; deadline: number }) {
  const info = await lstat(home, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw new ProvisionError('unsafe_root');
  const installed = ownedBy(info, 1000n, 0o700n);
  // Otherwise only the Docker-created root:root 0755 volume that setup itself would accept.
  if (!installed && !ownedBy(info, 0n, 0o755n)) throw new ProvisionError('unsafe_root');
  if (installed) enterContainerIdentity();
  const report = await checkStorage({ parent: installed ? join(home, 'maintenance') : home, operation });
  return storageResult(report);
}
/** `setup move-data`: copies the read-only host folder into the fresh volume (decision 037). */
async function moveData(captured: Captured, context: ProvisionContext, move: MoveArguments) {
  if (!captured.hostHome) throw new ProvisionError('invalid_input');
  return moveInstallationData({
    home: captured.home,
    hostHome: captured.hostHome,
    operationId: move.operationId,
    project: `beetle-${captured.instance}`,
    request: () => composeRequest(false, captured, context, undefined),
    context,
  });
}
/**
 * The request this run proves. For `setup origin` the target is BEETLE_ORIGIN, already held to
 * the access and bind rules; the installation is resolved with the origin it was recorded with.
 */
async function composeRequest(
  fresh: boolean,
  captured: Captured,
  context: ProvisionContext,
  origin: OriginArguments | undefined,
  storeMove?: StoreMoveArguments,
): Promise<ProvisionRequest> {
  if (origin && fresh) throw new ProvisionError('invalid_input');
  // Decision 044: a fresh install with BEETLE_S3_* writes the store's marker and records the
  // binding (`provisionFreshInstallation`); an existing one compares them (`installedRequest`).
  if (fresh) return createStarterRequest(captured.options, await measureDaemon(context));
  const starter = createStarterRequest(captured.options);
  const candidates = origin ? [origin.from, captured.options.externalOrigin] : undefined;
  return installedRequest(starter, context, captured.loopbackDefault, candidates, {
    ...(storeMove ? { storeMove: storeMove.store } : {}),
  });
}
async function initialize(input: {
  fresh: boolean;
  home: ComposeHome;
  homePath: string;
  gate: ComposeGate;
  request: ProvisionRequest;
  context: ProvisionContext;
  upgradeOnStart: Parameters<typeof migrateOnStart>[0];
  retryUpgrade: string | undefined;
}) {
  const { fresh, home, gate, request, context } = input;
  if (fresh) {
    await home.clearEmptySkeleton();
    const installed = await provisionFreshInstallation(request, context);
    await gate.ready(installed.installationId);
    reportMetadataStore(installed.metadataStore);
    const report = installed.metadataStore ? { metadataStore: installed.metadataStore } : {};
    return { installationId: installed.installationId, status: 'created', ...report };
  }
  const ready = await inspectReadyConfiguration(request, context).catch((error: unknown) =>
    explainUpgradeRequired(input.homePath, request.root, error).catch(migrateOnStartOr(input.retryUpgrade)),
  );
  if (ready === MIGRATE) return migrateOnStart(input.upgradeOnStart);
  const installed = ready;
  gate.matchInstallation(installed.installationId);
  if (installed.upgrade !== 'awaiting_activation')
    return { installationId: installed.installationId, status: 'unchanged' };
  const status = await settleFencedStart({ home: input.homePath, request, context });
  return { installationId: installed.installationId, status };
}
interface UpgradeRun {
  fresh: boolean;
  home: string;
  gate: ComposeGate;
  request: ProvisionRequest;
  context: ProvisionContext;
  action: UpgradeAction;
  /** `BEETLE_ACCESS`, which a loopback origin does not say: the candidate starts in the mode the backend will. */
  access: 'local' | 'network';
  backendImage: string | undefined;
  /** Decisions 044 and 058: the candidate backend's BEETLE_S3_*, AWS_* and BEETLE_OIDC_* entries. */
  storeEnvironment: readonly string[];
}
/** The health check's candidate: the Compose agent and backend services, started by this container. */
function candidateFor(input: UpgradeRun, backendImage: string): CandidateFactory {
  return (operation) =>
    composeCandidate({
      ...operation,
      docker: input.context.docker,
      signal: input.context.signal,
      deadline: input.context.deadline,
      home: input.home,
      root: input.request.root,
      externalOrigin: input.request.externalOrigin,
      access: input.access,
      backendImage,
      agentContainer: input.request.agentContainer,
      storeEnvironment: input.storeEnvironment,
    });
}
async function upgrade(input: UpgradeRun) {
  if (input.fresh) throw new ProvisionError('invalid_input');
  const result = await upgradeInstallation(
    {
      request: input.request,
      action: input.action,
      upgradeDirectory: join(input.home, 'upgrade'),
      extras: [{ name: 'bootstrap.sqlite', path: join(input.home, 'bootstrap.sqlite') }],
      originDirectory: join(input.home, 'origin'),
      ...(input.backendImage ? { candidate: candidateFor(input, input.backendImage) } : {}),
    },
    input.context,
  );
  if (result.installationId !== null) input.gate.matchInstallation(result.installationId);
  return withRestore(result);
}
