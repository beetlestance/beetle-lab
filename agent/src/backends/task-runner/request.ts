import { ENGINE_LINK_LAUNCH_ENV, ENGINE_LINK_REPORT_URL_ENV } from '@beetle/contracts/engine-link';
import type { FailureReason, RunSize } from '../../engine-provider/types.js';
import type { RuntimePlan } from '../docker/prepare.js';

/** The only variables Lab itself sets; the plan's others are the image's own, which the registered task already has. */
const linkVariables = new Set([ENGINE_LINK_REPORT_URL_ENV, ENGINE_LINK_LAUNCH_ENV]);
const variable = /^[A-Za-z_][A-Za-z0-9_]{0,254}$/u;
const scratch = ['/beetle/input', '/beetle/output', '/beetle/secrets'];
/** The runner's alphabet for an idempotency key (the attempt id). */
const idempotencyKey = /^[A-Za-z0-9._:-]{1,128}$/u;
/** Caller labels the runner accepts: a key of at most 63 of `[A-Za-z0-9._-]` and a value of at most 253 characters. */
const labelKey = /^[A-Za-z0-9._-]{1,63}$/u;
const MEBIBYTE = 1_048_576;
export type Request =
  | { readonly ok: true; readonly key: string; readonly body: object }
  | { readonly ok: false; readonly reason: FailureReason };
const refuse = (reason: FailureReason): Request => ({ ok: false, reason });

export const INSTALLATION_LABEL = 'dev.beetle.installation';
export const ATTEMPT_LABEL = 'dev.beetle.attempt';
/** The plan's size as a run size, the same reading the `docker` provider makes. */
export function sizeOfPlan(plan: RuntimePlan): RunSize {
  const host = plan.spec.HostConfig;
  return { cpuMillis: Math.ceil(host.NanoCpus / 1_000_000), memoryBytes: host.Memory, pids: host.PidsLimit };
}
const positive = (size: RunSize): boolean => size.cpuMillis >= 1 && size.memoryBytes >= 1 && size.pids >= 1;
function environment(entries: readonly string[]): Record<string, string> | undefined {
  const result: Record<string, string> = {};
  for (const entry of entries) {
    const at = entry.indexOf('=');
    const name = entry.slice(0, at);
    if (at < 1 || !variable.test(name) || name in result) return undefined;
    if (linkVariables.has(name)) result[name] = entry.slice(at + 1);
  }
  return result;
}
/**
 * Nothing a runner task cannot express may be silently dropped: a plan that wants a staged mount, a bind, a
 * capability beyond the reporter's two or no network cannot run there, so it is refused before any call. The
 * task's own security settings are the operator's (docs/system/contracts/task-runner.md).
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
/** The labels the runner stores on a run (it namespaces them), enough for `reap` to find an installation's runs. */
export function labelsOf(plan: RuntimePlan): Record<string, string> {
  const labels = plan.spec.Labels;
  return Object.fromEntries(
    Object.entries(labels).filter(([key, value]) => labelKey.test(key) && value.length <= 253 && value.length > 0),
  );
}
/**
 * The one POST body a plan becomes: CPU and memory (a whole number of MiB, rounded up), PID cap, the engine's
 * link variables and labels. No command: the engine image's own entrypoint is the profile's. Returns a refusal before any call.
 */
export function startRequest(plan: RuntimePlan): Request {
  const size = sizeOfPlan(plan);
  const env = environment(plan.spec.Env);
  if (!expressible(plan)) return refuse('unsupported');
  if (!env || !positive(size) || !plan.spec.Cmd.every((argument) => typeof argument === 'string'))
    return refuse('invalid_input');
  const labels = labelsOf(plan);
  const key = labels[ATTEMPT_LABEL];
  if (!labels[INSTALLATION_LABEL] || !key || !idempotencyKey.test(key)) return refuse('invalid_input');
  return {
    ok: true,
    key,
    body: {
      resources: {
        memory_mb: Math.ceil(size.memoryBytes / MEBIBYTE),
        cpus: size.cpuMillis / 1000,
        pids_limit: size.pids,
      },
      env,
      labels,
    },
  };
}
