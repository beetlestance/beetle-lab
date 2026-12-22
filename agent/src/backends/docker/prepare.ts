import { runtimeName } from '../../runtime-identity.js';
export { runtimeName } from '../../runtime-identity.js';
import { exportEnvironment } from './export-binding.js';
import { createHash } from 'node:crypto';
import { isAbsolute, join, normalize } from 'node:path';
import { RUNNER_MAXIMUM_OFFER_BYTES, encodeJson, validate, validatePrimitive } from '@beetle/contracts';
import type { EngineManifest, Offer } from '@beetle/contracts';
import { failure } from './types.js';
import { validImageBaseline } from './image-baseline.js';
import { temporaryMounts, validTemporaryProfile } from './temporary.js';
import type {
  CreateSpec,
  DockerMount,
  InstallationProfile,
  PrepareInput,
  ReportBinding,
  Result,
  StagedRoots,
} from './types.js';
import { ENGINE_LINK_LAUNCH_ENV, ENGINE_LINK_REPORT_URL_ENV } from '@beetle/contracts/engine-link';

const budgetKeys = ['cpuMillis', 'memoryBytes', 'pids', 'timeoutMs', 'outputBytes'] as const;
const hash = (input: unknown): string => createHash('sha256').update(encodeJson(input, 65_536)).digest('hex');
export const normalizeIdentity = (value: string): string => value.toLowerCase();

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function validRoot(value: string): boolean {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    isAbsolute(value) &&
    value !== '/' &&
    normalize(value) === value &&
    !value.split('/').includes('..') &&
    !Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) &&
    !/(?:^|\/)(?:docker\.sock|containerd\.sock|proc|sys|dev|run|var\/run)(?:\/|$)/u.test(value)
  );
}
function validProfile(profile: InstallationProfile): boolean {
  if (!validatePrimitive('uuid', profile.installationId).ok || !validRoot(profile.stagingRoot)) return false;
  if (!/^[1-9][0-9]{0,8}:[1-9][0-9]{0,8}$/u.test(profile.user)) return false;
  if (!validTemporaryProfile(profile)) return false;
  return (
    validImageBaseline(profile) &&
    budgetKeys.every((key) => Number.isSafeInteger(profile.maximumBudget[key]) && profile.maximumBudget[key] > 0)
  );
}
const reportUrl = /^http:\/\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}:[1-9][0-9]{0,4}$/u;
function validReport(report: ReportBinding | undefined): report is ReportBinding {
  return !!report && reportUrl.test(report.url) && /^beetle-[0-9a-f]{64}:[0-9a-f]{64}$/u.test(report.launch);
}
function approved(offer: Offer, manifest: EngineManifest, profile: InstallationProfile): boolean {
  if (offer.engine.id !== manifest.engineId || offer.engine.imageDigest !== manifest.imageDigest) return false;
  if (manifest.imageDigest !== profile.imageDigest || !manifest.backends.includes('docker')) return false;
  if (!approvedEntryPoint(manifest, profile)) return false;
  if (offer.requiredCapabilities.some((capability) => !manifest.capabilities.includes(capability))) return false;
  if (!['cpu', 'memory', 'pids'].every((control) => manifest.supportedControls.includes(control as 'cpu')))
    return false;
  if (!approvedNetwork(manifest, profile)) return false;
  return budgetKeys.every(
    (key) => offer.budget[key] >= manifest.minimumBudget[key] && offer.budget[key] <= profile.maximumBudget[key],
  );
}
function approvedEntryPoint(manifest: EngineManifest, profile: InstallationProfile): boolean {
  return (
    manifest.entrypoint.executable === profile.entrypoint.executable &&
    hash(manifest.entrypoint.arguments) === hash(profile.entrypoint.arguments)
  );
}
function approvedNetwork(manifest: EngineManifest, profile: InstallationProfile): boolean {
  return (
    profile.network.profile === manifest.network.profile &&
    !(manifest.network.required && profile.network.profile === 'none')
  );
}
function validGeneration(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}
function networkName(profile: InstallationProfile): string | undefined {
  if (profile.network.profile === 'none') return profile.network.name === 'none' ? 'none' : undefined;
  if (profile.network.profile !== 'target-egress') return undefined;
  return /^beetle-[a-z0-9][a-z0-9_-]{0,63}$/u.test(profile.network.name) ? profile.network.name : undefined;
}
const volumeName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u;
/** A volume subpath is relative, normalised and never climbs out of the volume. */
export function validSubpath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    !value.startsWith('/') &&
    normalize(value) === value &&
    !value.split('/').some((part) => part === '..' || part === '.' || part === '') &&
    !Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}
function stagedMount(roots: StagedRoots, key: 'input' | 'output' | 'secrets', name: string): DockerMount | undefined {
  const source = roots[key]!;
  const volume = roots.volume;
  if (volume) {
    if (!volumeName.test(volume.name) || !validSubpath(volume.subpath)) return undefined;
    return {
      Type: 'volume',
      Source: volume.name,
      Target: `/beetle/${key}`,
      ReadOnly: key !== 'output',
      VolumeOptions: { NoCopy: true, Subpath: `${volume.subpath}/${name}/${key}` },
    };
  }
  return {
    Type: 'bind',
    Source: source,
    Target: `/beetle/${key}`,
    ReadOnly: key !== 'output',
    BindOptions: {
      Propagation: 'rprivate',
      NonRecursive: false,
      CreateMountpoint: false,
      ReadOnlyNonRecursive: false,
      ReadOnlyForceRecursive: key !== 'output',
    },
  };
}
function mounts(roots: StagedRoots, profile: InstallationProfile, name: string): DockerMount[] | undefined {
  const taskRoot = join(profile.stagingRoot, name);
  const result: DockerMount[] = [];
  for (const key of ['input', 'output', 'secrets'] as const) {
    const source = roots[key];
    if (key === 'secrets' && source === undefined && !profile.report) continue;
    if (source !== join(taskRoot, key) || !validRoot(source)) return undefined;
    // A reporting engine mounts nothing from staging: the agent fills its own folders over HTTP, and the
    // engine's three folders are disk-backed anonymous volumes the daemon removes with the container.
    const mount = profile.report ? scratchMount(key) : stagedMount(roots, key, name);
    if (!mount) return undefined;
    result.push(mount);
  }
  return result;
}
function scratchMount(key: 'input' | 'output' | 'secrets'): DockerMount {
  return { Type: 'volume', Target: `/beetle/${key}`, ReadOnly: false };
}
/**
 * The agent's own view of a plan's output folder: the bind source, or for a volume subpath
 * the staged directory the plan was prepared from.
 */
export function planOutputDirectory(plan: RuntimePlan): string | undefined {
  const mount = plan.spec.HostConfig.Mounts.find((value) => value.Target === '/beetle/output');
  if (!mount || mount.ReadOnly) return undefined;
  // A reporting engine's folder is its own; the agent fills the staged folder from the engine's uploads.
  if (plan.reporting) return scratchOutput(mount) ? plan.directories.output : undefined;
  if (mount.Type === 'bind') return mount.Source;
  return stagedSubpath(mount, plan.name) ? plan.directories.output : undefined;
}
const scratchOutput = (mount: DockerMount): boolean => mount.Type === 'volume' && !('Source' in mount);
const stagedSubpath = (mount: DockerMount, name: string): boolean =>
  mount.Type === 'volume' &&
  'VolumeOptions' in mount &&
  'Subpath' in mount.VolumeOptions &&
  mount.VolumeOptions.Subpath.endsWith(`/${name}/output`);

/** Immutable private handle. Config and secret values are deliberately absent from the Docker specification. */
const planToken = Symbol('runtime-plan');
const plans = new WeakSet<object>();
export function isRuntimePlan(value: unknown): value is RuntimePlan {
  return value !== null && typeof value === 'object' && plans.has(value);
}
interface PlanFields {
  readonly name: string;
  readonly specDigest: string;
  readonly spec: CreateSpec;
  readonly directories: RuntimePlan['directories'];
  readonly stagingUser: string;
  readonly reporting: boolean;
}
export class RuntimePlan {
  readonly name: string;
  readonly specDigest: string;
  readonly spec: CreateSpec;
  /** Agent-view staged folders; not part of the Docker specification or its digest. */
  readonly directories: Readonly<{ input: string; output: string; secrets?: string }>;
  /** The user that owns the staged folders on the agent side; the engine's own user may differ. */
  readonly stagingUser: string;
  /** The engine reports over HTTP (decision 074); its output arrives in the staged folder from uploads. */
  readonly reporting: boolean;
  private constructor(fields: PlanFields, token: symbol) {
    if (token !== planToken) throw new Error('invalid_runtime_plan');
    this.name = fields.name;
    this.specDigest = fields.specDigest;
    this.spec = fields.spec;
    this.directories = fields.directories;
    this.stagingUser = fields.stagingUser;
    this.reporting = fields.reporting;
    plans.add(this);
    freeze(this);
  }
  static prepare(input: PrepareInput): Result<RuntimePlan> {
    try {
      const snapshot = prepareSnapshot(input);
      if (!snapshot.ok) return snapshot;
      const { name, spec, directories, stagingUser, reporting } = snapshot.value;
      return { ok: true, value: RuntimePlan.#create(name, spec, directories, stagingUser, reporting) };
    } catch {
      return failure('invalid_input');
    }
  }
  static #create(
    name: string,
    spec: CreateSpec,
    directories: RuntimePlan['directories'],
    stagingUser: string,
    reporting: boolean,
  ): RuntimePlan {
    const specDigest = hash(spec);
    const labelled = { ...spec, Labels: { ...spec.Labels, 'dev.beetle.spec': specDigest } };
    return new RuntimePlan({ name, specDigest, spec: labelled, directories, stagingUser, reporting }, planToken);
  }
}

const stagedDirectories = (staged: StagedRoots): RuntimePlan['directories'] => ({
  input: staged.input,
  output: staged.output,
  ...(staged.secrets === undefined ? {} : { secrets: staged.secrets }),
});
/** A reporting profile needs its binding, and any other profile must not carry one. */
const reportMatches = (profile: InstallationProfile, report: ReportBinding | undefined): boolean =>
  profile.report === true ? validReport(report) : !report;
const snapshotReport = (value: ReportBinding | undefined): ReportBinding | undefined =>
  value ? (JSON.parse(encodeJson(value, 4096)) as ReportBinding) : undefined;
const reportEnvironment = (report: ReportBinding | undefined): string[] =>
  report ? [`${ENGINE_LINK_REPORT_URL_ENV}=${report.url}`, `${ENGINE_LINK_LAUNCH_ENV}=${report.launch}`] : [];
function bindings(staged: StagedRoots, profile: InstallationProfile, name: string) {
  const boundMounts = mounts(staged, profile, name);
  const network = networkName(profile);
  return boundMounts && network ? { boundMounts, network } : undefined;
}
function prepareSnapshot(
  input: PrepareInput,
): Result<{
  name: string;
  spec: CreateSpec;
  directories: RuntimePlan['directories'];
  stagingUser: string;
  reporting: boolean;
}> {
  const raw: unknown = JSON.parse(encodeJson(input.offer, RUNNER_MAXIMUM_OFFER_BYTES));
  const rawManifest: unknown = JSON.parse(encodeJson(input.manifest, 65_536));
  const profile = JSON.parse(encodeJson(input.profile, 65_536)) as InstallationProfile;
  const staged = JSON.parse(encodeJson(input.staged, 4096)) as StagedRoots;
  const report = snapshotReport(input.report);
  const offer = validate('Offer', raw);
  const manifest = validate('EngineManifest', rawManifest);
  if (!offer.ok || !manifest.ok) return failure('invalid_input');
  if (!validProfile(profile) || !validGeneration(input.generation) || !reportMatches(profile, report))
    return failure('invalid_input');
  if (input.requireHardOutputQuota || !approved(offer.value, manifest.value, profile)) return failure('unsupported');
  const environment = [
    ...exportEnvironment(input.assignment, offer.value, manifest.value, profile),
    ...reportEnvironment(report),
  ];
  const nanoCpus = offer.value.budget.cpuMillis * 1_000_000;
  if (!Number.isSafeInteger(nanoCpus)) return failure('unsupported');
  const name = runtimeName({ installationId: profile.installationId, ...offer.value, generation: input.generation });
  const bound = bindings(staged, profile, name);
  if (!bound) return failure('invalid_input');
  const { boundMounts, network } = bound;
  return {
    ok: true,
    value: {
      name,
      directories: stagedDirectories(staged),
      stagingUser: profile.user,
      reporting: profile.report === true,
      spec: createSpec({
        offer: offer.value,
        profile,
        generation: input.generation,
        boundMounts,
        nanoCpus,
        network,
        environment,
      }),
    },
  };
}

interface CreateSpecInput {
  offer: Offer;
  profile: InstallationProfile;
  generation: number;
  boundMounts: DockerMount[];
  nanoCpus: number;
  network: string;
  environment: readonly string[];
}
function createSpec(input: CreateSpecInput): CreateSpec {
  const { offer, profile } = input;
  return {
    Image: profile.imageDigest,
    // A reporting engine starts as root with only SETUID and SETGID; its entrypoint runs k6 as the staging user.
    User: profile.report ? '0:0' : profile.user,
    Entrypoint: [profile.entrypoint.executable],
    Cmd: [...profile.entrypoint.arguments],
    Env: [...input.environment],
    Healthcheck: { Test: ['NONE'] },
    StopSignal: 'SIGTERM',
    WorkingDir: '/beetle/input',
    NetworkDisabled: input.network === 'none',
    Labels: {
      'dev.beetle.installation': normalizeIdentity(profile.installationId),
      'dev.beetle.organization': normalizeIdentity(offer.organizationId),
      'dev.beetle.workspace': normalizeIdentity(offer.workspaceId),
      'dev.beetle.attempt': normalizeIdentity(offer.attemptId),
      'dev.beetle.generation': String(input.generation),
      'dev.beetle.intent': offer.intentDigest,
    },
    HostConfig: {
      NanoCpus: input.nanoCpus,
      Memory: offer.budget.memoryBytes,
      MemorySwap: offer.budget.memoryBytes,
      PidsLimit: offer.budget.pids,
      ReadonlyRootfs: true,
      Privileged: false,
      CapDrop: ['ALL'],
      CapAdd: profile.report ? ['SETUID', 'SETGID'] : [],
      Runtime: profile.effectiveImage.defaultRuntime,
      OomKillDisable: false,
      Init: false,
      ShmSize: profile.tmpfsBytes,
      SecurityOpt: ['no-new-privileges:true'],
      NetworkMode: input.network,
      PidMode: '',
      IpcMode: 'private',
      UTSMode: '',
      CgroupnsMode: 'private',
      UsernsMode: '',
      GroupAdd: [],
      DeviceCgroupRules: [],
      Links: [],
      ExtraHosts: [],
      Dns: [],
      DnsOptions: [],
      DnsSearch: [],
      Sysctls: {},
      StorageOpt: {},
      ReadonlyPaths: ['/proc/bus', '/proc/fs', '/proc/irq', '/proc/sys', '/proc/sysrq-trigger'],
      MaskedPaths: [
        '/proc/acpi',
        '/proc/asound',
        '/proc/interrupts',
        '/proc/kcore',
        '/proc/keys',
        '/proc/latency_stats',
        '/proc/timer_list',
        '/proc/timer_stats',
        '/proc/sched_debug',
        '/proc/scsi',
        '/sys/firmware',
        '/sys/devices/virtual/powercap',
      ],
      PublishAllPorts: false,
      PortBindings: {},
      Devices: [],
      DeviceRequests: [],
      Binds: [],
      VolumesFrom: [],
      RestartPolicy: { Name: 'no', MaximumRetryCount: 0 },
      AutoRemove: false,
      Mounts: input.boundMounts,
      Tmpfs: temporaryMounts(profile),
      LogConfig: { Type: 'none', Config: {} },
    },
  };
}

export const prepareRuntime = RuntimePlan.prepare;
