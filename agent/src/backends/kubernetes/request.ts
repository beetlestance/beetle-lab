import type { KubernetesSettings } from '../../engine-provider/kubernetes-settings.js';
import type { FailureReason, RunSize } from '../../engine-provider/types.js';
import type { RuntimePlan } from '../docker/prepare.js';

const variable = /^[A-Za-z_][A-Za-z0-9_]{0,254}$/u;
const scratch = ['/beetle/input', '/beetle/output', '/beetle/secrets'];
/** The engine stops within this many seconds of SIGTERM, then gets SIGKILL; the reporter's own grace is 8 s. */
export const TERMINATION_GRACE_SECONDS = 10;
/**
 * How long an engine pod stays on a node the cluster has stopped hearing from, instead of the default 300 s: its
 * link to the agent is lost after 30 s, so the run is over, and it must close `runtime_lost` before its own timeout.
 */
export const NODE_LOST_TOLERATION_SECONDS = 30;
const tolerations = ['node.kubernetes.io/not-ready', 'node.kubernetes.io/unreachable'].map((key) => ({
  key,
  operator: 'Exists',
  effect: 'NoExecute',
  tolerationSeconds: NODE_LOST_TOLERATION_SECONDS,
}));
export type Request =
  { readonly ok: true; readonly job: object } | { readonly ok: false; readonly reason: FailureReason };
const refuse = (reason: FailureReason): Request => ({ ok: false, reason });

/** The label every object of one run carries; a Job name must be a label, so it is the runtime name cut to fit. */
export const RUN_LABEL = 'beetle.dev/run';
export const jobName = (plan: RuntimePlan): string => plan.name.slice(0, 55);
export function labelsOf(plan: RuntimePlan): Record<string, string> {
  const labels = plan.spec.Labels;
  return {
    'app.kubernetes.io/managed-by': 'beetle-lab',
    'beetle.dev/installation': labels['dev.beetle.installation'] ?? '',
    'beetle.dev/attempt': labels['dev.beetle.attempt'] ?? '',
    'beetle.dev/generation': labels['dev.beetle.generation'] ?? '',
    [RUN_LABEL]: jobName(plan),
  };
}
/** The plan's size as a run size, the same reading the `docker` provider makes. */
export function sizeOfPlan(plan: RuntimePlan): RunSize {
  const host = plan.spec.HostConfig;
  return { cpuMillis: Math.ceil(host.NanoCpus / 1_000_000), memoryBytes: host.Memory, pids: host.PidsLimit };
}
function environment(entries: readonly string[]): { name: string; value: string }[] | undefined {
  const result: { name: string; value: string }[] = [];
  for (const entry of entries) {
    const at = entry.indexOf('=');
    const name = entry.slice(0, at);
    if (at < 1 || !variable.test(name) || result.some((item) => item.name === name)) return undefined;
    result.push({ name, value: entry.slice(at + 1) });
  }
  return result;
}
/** The one scratch tmpfs size the Docker spec asks for, in bytes. */
function scratchBytes(plan: RuntimePlan): number | undefined {
  const entries = Object.entries(plan.spec.HostConfig.Tmpfs);
  const [path, options] = entries[0] ?? [];
  if (entries.length !== 1 || path !== '/tmp') return undefined;
  const size = /(?:^|,)size=([0-9]{1,12})(?:,|$)/u.exec(options ?? '')?.[1];
  return size === undefined ? undefined : Number(size);
}
/**
 * Nothing a Job cannot express may be silently dropped: a plan that wants a staged mount, a bind, a
 * capability beyond the reporter's two or no network cannot run as a pod, so it is refused here.
 */
function expressible(plan: RuntimePlan): boolean {
  const host = plan.spec.HostConfig;
  const mounts = host.Mounts.map((mount) => mount.Target).sort();
  return (
    plan.reporting &&
    !plan.spec.NetworkDisabled &&
    host.Binds.length === 0 &&
    !host.Privileged &&
    host.Mounts.every((mount) => mount.Type === 'volume' && !('Source' in mount)) &&
    mounts.join() === [...scratch].sort().join() &&
    host.CapAdd.every((capability) => capability === 'SETUID' || capability === 'SETGID')
  );
}
/**
 * The engine container's security context. The reporter starts as root and drops the run to uid 1000 so k6
 * cannot read the run's token (decision 074); that needs SETUID and SETGID, which PodSecurity `restricted`
 * refuses, so the namespace enforces `baseline` (decision 061). Everything else baseline allows is still closed.
 */
const securityContext = {
  runAsUser: 0,
  runAsNonRoot: false,
  privileged: false,
  allowPrivilegeEscalation: false,
  readOnlyRootFilesystem: true,
  capabilities: { drop: ['ALL'], add: ['SETUID', 'SETGID'] },
  seccompProfile: { type: 'RuntimeDefault' },
};
/**
 * An emptyDir is root's, mode 0777; the Docker engine's volumes are copied from the image as 1000:1000 mode 0700,
 * which the core (uid 1000) relies on to chmod its own folders. A short root step with one capability, CHOWN,
 * gives the Job's volumes the same owner before the engine starts, so the engine image is the same everywhere.
 */
function ownership(settings: KubernetesSettings): object {
  const paths = scratch.join(' ');
  return {
    name: 'folders',
    image: settings.image,
    imagePullPolicy: settings.imagePullPolicy,
    command: ['/bin/sh', '-c', `chmod 0700 ${paths} && chown 1000:1000 ${paths}`],
    resources: { requests: { cpu: '10m', memory: '16Mi' }, limits: { cpu: '100m', memory: '32Mi' } },
    securityContext: { ...securityContext, capabilities: { drop: ['ALL'], add: ['CHOWN'] } },
    volumeMounts: scratch.map((path) => ({ name: path.split('/').pop()!, mountPath: path })),
  };
}
function container(plan: RuntimePlan, settings: KubernetesSettings, env: object[]): object {
  const host = plan.spec.HostConfig;
  const limits = { cpu: `${Math.ceil(host.NanoCpus / 1_000_000)}m`, memory: String(host.Memory) };
  return {
    name: settings.container,
    image: settings.image,
    imagePullPolicy: settings.imagePullPolicy,
    command: [...plan.spec.Entrypoint],
    args: [...plan.spec.Cmd],
    workingDir: plan.spec.WorkingDir,
    env,
    resources: { requests: limits, limits },
    securityContext,
    volumeMounts: [...scratch.map((path) => ({ name: path.split('/').pop()!, mountPath: path })), tmpMount],
  };
}
const tmpMount = { name: 'tmp', mountPath: '/tmp' };
function volumes(tmpBytes: number): object[] {
  return [
    ...scratch.map((path) => ({ name: path.split('/').pop()!, emptyDir: {} })),
    // Memory-backed like the Docker tmpfs, so it counts against the memory limit that bounds k6.
    { name: 'tmp', emptyDir: { medium: 'Memory', sizeLimit: String(tmpBytes) } },
  ];
}
/**
 * The one Job a plan becomes. The pod carries CPU and memory requests equal to limits, the engine
 * container's environment and command, labels and nothing else the operator did not choose (decision 061).
 * Returns a refusal before any API call.
 */
export function jobFor(plan: RuntimePlan, settings: KubernetesSettings): Request {
  const size = sizeOfPlan(plan);
  const env = environment(plan.spec.Env);
  const tmpBytes = scratchBytes(plan);
  if (!expressible(plan)) return refuse('unsupported');
  if (!env || !tmpBytes || size.cpuMillis < 1 || size.memoryBytes < 1) return refuse('invalid_input');
  if (!plan.spec.Cmd.every((argument) => typeof argument === 'string')) return refuse('invalid_input');
  const labels = labelsOf(plan);
  if (!labels['beetle.dev/installation'] || !labels['beetle.dev/attempt']) return refuse('invalid_input');
  return {
    ok: true,
    job: {
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: {
        name: jobName(plan),
        namespace: settings.namespace,
        labels,
        annotations: { 'beetle.dev/name': plan.name },
      },
      spec: {
        parallelism: 1,
        completions: 1,
        backoffLimit: 0,
        ttlSecondsAfterFinished: settings.ttlSecondsAfterFinished,
        template: {
          metadata: { labels },
          spec: {
            restartPolicy: 'Never',
            automountServiceAccountToken: false,
            enableServiceLinks: false,
            terminationGracePeriodSeconds: TERMINATION_GRACE_SECONDS,
            tolerations,
            securityContext: { seccompProfile: { type: 'RuntimeDefault' } },
            ...(settings.imagePullSecret ? { imagePullSecrets: [{ name: settings.imagePullSecret }] } : {}),
            initContainers: [ownership(settings)],
            containers: [container(plan, settings, env)],
            volumes: volumes(tmpBytes),
          },
        },
      },
    },
  };
}
