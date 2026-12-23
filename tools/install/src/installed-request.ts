import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { INSTALLATION_RECEIPT_BYTES, selectInstalledConfiguration } from '@beetle/contracts/installation-generation';
import { captureInstalledConfiguration } from '../../../agent/src/bootstrap/index.js';
import { captureInstallationRecord } from '../../../app/src/bootstrap/configuration.js';
import { BindingChangedError, ProvisionError } from '../types.js';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { canonical, capture, digest } from './capture.js';
import { configurationStatePath, installedEngine, paths } from './configuration.js';
import { captureOriginSelector } from './origin-selector.js';
import type { OriginSelector } from './origin-selector.js';
import { PrivateFiles } from './files.js';
import { parse } from './receipt.js';
import {
  captureRecordedImages,
  combinations,
  requestImages,
  spellings,
  validReference,
  withImages,
} from './image-names.js';
import type { RecordedImages } from './image-names.js';
import { validRelease } from './release.js';
import type { ImageNames } from '../types.js';
import { captureStoreBinding, compareStoreBinding } from '../../../app/src/bootstrap/store-binding.js';
import { compareMetadataBinding } from '../../../app/src/bootstrap/metadata-store.js';
import type { StoreBinding } from '../../../app/src/bootstrap/store-binding.js';

const absent = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'ENOENT';
const decode = (value: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(value);
function valid(condition: unknown): asserts condition {
  if (!condition) throw new ProvisionError('recovery_required');
}
type Baseline = {
  receipt: Record<string, unknown>;
  agent: string;
  installation: string;
  backendAgent: string;
  origin?: OriginSelector;
  images?: RecordedImages;
  /** The selector's external store binding (decision 044); absent while the stores are local. */
  stores?: StoreBinding;
  /** The selector (`configuration-state.json`), whose generation pins the images in use now. */
  selector?: Record<string, unknown>;
};
/** The provisioned receipt without the selector-only fields, so only baseline files are selected. */
function baselineReceipt(value: unknown): Record<string, unknown> | undefined {
  valid(value !== null && typeof value === 'object' && !Array.isArray(value));
  const { generation: _generation, upgradeFence: _fence, ...receipt } = value as Record<string, unknown>;
  void _generation;
  void _fence;
  return receipt.phase === 'ready' ? receipt : undefined;
}
async function readBaseline(files: PrivateFiles, root: string): Promise<Baseline | undefined> {
  let bytes: Uint8Array;
  try {
    await files.pin(root);
    bytes = await files.read(join(root, 'installation.json'), INSTALLATION_RECEIPT_BYTES);
  } catch (cause) {
    // No provisioned receipt yet: interrupted first setup resumes with this release's request.
    if (absent(cause)) return undefined;
    throw cause;
  }
  const receipt = baselineReceipt(parse(bytes));
  if (!receipt) return undefined;
  await files.pin(join(root, 'config'));
  const p = paths(root);
  const [agent, installation, backendAgent] = await Promise.all(
    [p.agent, p.installation, p.backendAgent].map(async (path) => decode(await files.read(path))),
  );
  const { origin, images, stores, selector } = await selected(files, root);
  return {
    receipt,
    agent: agent!,
    installation: installation!,
    backendAgent: backendAgent!,
    ...(origin ? { origin } : {}),
    ...(images ? { images } : {}),
    ...(stores ? { stores } : {}),
    ...(selector ? { selector } : {}),
  };
}
/**
 * The selector, with its changed origin, recorded image references and store binding, if any;
 * an absent selector (older installation) has none.
 */
async function selected(
  files: PrivateFiles,
  root: string,
): Promise<{
  origin?: OriginSelector;
  images?: RecordedImages;
  stores?: StoreBinding;
  selector?: Record<string, unknown>;
}> {
  let bytes: Uint8Array;
  try {
    bytes = await files.read(configurationStatePath(root), INSTALLATION_RECEIPT_BYTES);
  } catch (cause) {
    if (absent(cause)) return {};
    throw cause;
  }
  const selector = record(parse(bytes));
  return {
    selector,
    ...(Object.hasOwn(selector, 'origin') ? { origin: captureOriginSelector(selector.origin) } : {}),
    ...(Object.hasOwn(selector, 'imageNames') ? { images: captureRecordedImages(selector.imageNames) } : {}),
    ...(Object.hasOwn(selector, 'stores') ? { stores: recordedStores(selector) } : {}),
  };
}
/** Only a version 2 or later selector records a binding, for its own installation (decision 044). */
function recordedStores(selector: Record<string, unknown>): StoreBinding {
  valid(selector.version === 2 || selector.version === 3);
  try {
    return captureStoreBinding(selector.stores, String(selector.installationId));
  } catch (cause) {
    throw new ProvisionError('recovery_required', { cause });
  }
}
/**
 * Decision 044: the BEETLE_S3_* environment must name the recorded artefact store exactly. A
 * store named for an installation that keeps its artefacts locally, a changed setting or a
 * dropped one refuses as `binding_changed artefact_store`; nothing is re-pinned.
 */
function storesChecked(baseline: Baseline, context: ProvisionContext, moving: StoreMove | undefined): void {
  if (moving !== 'artefacts') {
    try {
      compareStoreBinding(context.stores ?? null, baseline.stores);
    } catch (cause) {
      throw new BindingChangedError(['artefact_store'], { cause });
    }
  }
  // Plan P6: BEETLE_DATABASE_* must name the recorded database, or be unset for SQLite.
  if (moving !== 'metadata') {
    try {
      compareMetadataBinding(context.metadata?.settings ?? null, baseline.stores?.metadata);
    } catch (cause) {
      throw new BindingChangedError(['metadata_store'], { cause });
    }
  }
}
type StoreMove = 'artefacts' | 'metadata';
function record(value: unknown): Record<string, unknown> {
  valid(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
/** Bindings the baseline configuration records, as fixed names; values never leave this function. */
function changedBindings(request: ProvisionRequest, agent: unknown, backendAgent: unknown): string[] {
  const a = record(agent);
  const installation = record(a.installation);
  const engines = a.engines;
  valid(Array.isArray(engines) && engines.length > 0);
  const network = record(record(record(engines[0]).profile).network);
  const checks: [string, unknown, unknown][] = [
    ['root', a.journalDirectory, paths(request.root).agentJournal],
    ['agent_container', installation.agentContainer, request.agentContainer],
    ['target_network', network.name, request.targetNetwork],
    ['docker_socket', a.dockerSocket, request.dockerSocket],
    ['agent_origin', record(backendAgent).origin, request.agentOrigin],
  ];
  return checks.filter(([, installed, requested]) => installed !== requested).map(([name]) => name);
}
/**
 * Decision 031: an existing installation keeps the settings and admission policy it was
 * provisioned with. Returns this release's request with `installationValues` and
 * `agentPolicy` read from the baseline configuration (through their owning decoders), so a
 * changed starter default neither re-pins nor refuses it; the receipt's request digest still
 * proves everything else. Without a ready baseline the request is returned unchanged.
 * Recorded bindings that differ are refused by name (`binding_changed`), never re-pinned.
 * `formerOrigin` is the origin the installation would have recorded before decision 032 (the
 * loopback port); an installation set up with it refuses a changed origin as `external_origin`.
 * `storeMove` leaves that store's comparison to its move, the one command that may run with
 * `BEETLE_S3_*` (decision 049) or `BEETLE_DATABASE_*` (plan P6) set before `stores` records it.
 */
export async function installedRequest(
  request: ProvisionRequest,
  context: ProvisionContext,
  formerOrigin?: string,
  originCandidates?: readonly string[],
  options: { readonly storeMove?: StoreMove } = {},
): Promise<ProvisionRequest> {
  // Upgrade actions carry a longer overall deadline; each configuration step gets at most 30 s.
  const step = { ...context, deadline: Math.min(context.deadline, performance.now() + 30_000) };
  const c = capture(request, step);
  const files = new PrivateFiles(c);
  let baseline: Baseline | undefined;
  try {
    baseline = await readBaseline(files, c.request.root);
  } finally {
    await files.close();
  }
  if (!baseline) return c.request;
  // Decisions 049 and P6: a store move compares the environment with that store's binding itself.
  storesChecked(baseline, step, options.storeMove);
  try {
    const origins = originOptions(c.request, baseline, formerOrigin, originCandidates);
    const request = await recordedImages(pinned(c.request, baseline, step), baseline, step, origins);
    return originCandidates
      ? recordedOrigin(request, baseline, step, originCandidates)
      : originChecked(request, baseline, step, formerOrigin);
  } catch (cause) {
    if (cause instanceof ProvisionError) throw cause;
    throw new ProvisionError('recovery_required', { cause });
  }
}
function pinned(request: ProvisionRequest, baseline: Baseline, context: ProvisionContext): ProvisionRequest {
  const select = (name: 'agent.json' | 'installation.json' | 'backend-agent.json', text: string) =>
    selectInstalledConfiguration(baseline.receipt, name, text, digest);
  const agentFile = select('agent.json', baseline.agent);
  const changed = changedBindings(request, agentFile, select('backend-agent.json', baseline.backendAgent));
  if (changed.length) throw new BindingChangedError(changed);
  const agent = captureInstalledConfiguration(agentFile);
  const installation = captureInstallationRecord(select('installation.json', baseline.installation));
  return capture(
    {
      ...request,
      installationValues: installation.values,
      agentPolicy: agent.configuration,
      engine: installedEngine(agent, request.engine),
      ...(request.exportEngine ? { exportEngine: installedEngine(agent, request.exportEngine) } : {}),
    },
    context,
  ).request;
}
/**
 * For `setup origin`: the request as recorded, whichever origin it was recorded with. The
 * baseline is the selector's when a change exists, else the candidate (`--from`, or the
 * target when an earlier change returned to the baseline) whose digest matches.
 */
function recordedOrigin(
  request: ProvisionRequest,
  baseline: Baseline,
  context: ProvisionContext,
  candidates: readonly string[],
): ProvisionRequest {
  if (baseline.origin) return capture({ ...request, externalOrigin: baseline.origin.baseline }, context).request;
  for (const externalOrigin of candidates) {
    const recorded = capture({ ...request, externalOrigin }, context).request;
    if (digest(canonical(recorded)) === baseline.receipt.requestDigest) return recorded;
  }
  throw new BindingChangedError(['external_origin']);
}
/**
 * Decision 032: an installation serves its recorded origin unless `setup origin` changed it.
 * A changed origin is resolved back to the baseline the request digest was recorded with.
 */
function originChecked(request: ProvisionRequest, baseline: Baseline, context: ProvisionContext, former?: string) {
  if (baseline.origin) {
    if (request.externalOrigin !== baseline.origin.current) throw new BindingChangedError(['external_origin']);
    return capture({ ...request, externalOrigin: baseline.origin.baseline }, context).request;
  }
  const recorded = baseline.receipt.requestDigest;
  if (!former || former === request.externalOrigin || digest(canonical(request)) === recorded) return request;
  const before = capture({ ...request, externalOrigin: former }, context).request;
  if (digest(canonical(before)) === recorded) throw new BindingChangedError(['external_origin']);
  return request;
}
/** Origins the request digest may have been recorded with, for matching image references only. */
function originOptions(
  request: ProvisionRequest,
  baseline: Baseline,
  former: string | undefined,
  candidates: readonly string[] | undefined,
): string[] {
  if (baseline.origin) return [baseline.origin.baseline];
  return [...new Set([request.externalOrigin, ...(former ? [former] : []), ...(candidates ?? [])])];
}
/**
 * Decision 040: the request with the image references its digest was recorded with. The
 * selector names them; an installation from before it did (3.7.0 and earlier, until its next
 * upgrade) uses the current ones, or, when those no longer match, the spellings of the image
 * IDs pinned now (the selector's generation) or at setup (the receipt), the selected pins
 * first (`spellings`). Only the names matter: a combination is used only when it reproduces
 * the recorded digest exactly; with none, the current references stay and the digest check
 * refuses as before.
 */
async function recordedImages(
  request: ProvisionRequest,
  baseline: Baseline,
  context: ProvisionContext,
  origins: readonly string[],
): Promise<ProvisionRequest> {
  if (baseline.images) return capture(withImages(request, baseline.images.recorded), context).request;
  const matches = (names: ImageNames) =>
    origins.some(
      (externalOrigin) =>
        digest(canonical(capture({ ...withImages(request, names), externalOrigin }, context).request)) ===
        baseline.receipt.requestDigest,
    );
  if (matches(requestImages(request))) return request;
  const pins = [baseline.selector, baseline.receipt]
    .filter((receipt) => receipt !== undefined)
    .map((receipt) => imageIds(record(selectInstalledConfiguration(receipt, 'agent.json', baseline.agent, digest))));
  const release = baseline.selector?.release;
  // At most two IDs per role, each inspected once; `combinations` keeps sixteen names per role.
  const names = async (role: keyof ImageNames, given: string) => {
    const ids = [...new Set(pins.map((pin) => pin[role]).filter((value) => value !== undefined))];
    const held = (await Promise.all(ids.map((id) => repoTags(context, id)))).flat();
    return spellings({ role, held, given, ids, installed: validRelease(release) ? release : undefined });
  };
  const given = context.images ?? requestImages(request);
  const candidates = {
    agent: await names('agent', given.agent),
    engine: await names('engine', given.engine),
    ...(request.exportEngine ? { export: await names('export', given.export ?? request.exportEngine.image) } : {}),
  };
  const found = combinations(candidates).find(matches);
  return found ? capture(withImages(request, found), context).request : request;
}
function imageIds(agent: Record<string, unknown>): { agent: string; engine: string; export?: string } {
  const engines = agent.engines;
  valid(Array.isArray(engines) && engines.length >= 1 && engines.length <= 2);
  const id = (engine: unknown) => String(record(record(engine).profile).imageDigest);
  return {
    agent: String(record(agent.installation).agentImageId),
    engine: id(engines[0]),
    ...(engines[1] === undefined ? {} : { export: id(engines[1]) }),
  };
}
/** The local tags of one pinned image ID; an unreadable or absent image has none. */
async function repoTags(context: ProvisionContext, id: string): Promise<string[]> {
  if (!/^sha256:[a-f0-9]{64}$/u.test(id)) return [];
  try {
    const reply = await context.docker.request({
      method: 'GET',
      path: `/v1.47/images/${encodeURIComponent(id)}/json`,
      deadline: context.deadline,
      signal: context.signal,
    });
    if (!reply.ok || reply.status !== 200) return [];
    const body = record(reply.body);
    if (body.Id !== id) return [];
    // An image pulled by digest (a release Compose file) has no tag on the classic image
    // store; its `name@sha256:…` reference is in RepoDigests.
    const names = [body.RepoTags, body.RepoDigests].flatMap((list) => (Array.isArray(list) ? list : []));
    return [...new Set((names as unknown[]).filter(validReference))].slice(0, 8);
  } catch {
    return [];
  }
}
