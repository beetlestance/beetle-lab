import type { RunTaskCommandInput, Tag } from '@aws-sdk/client-ecs';
import { createHash } from 'node:crypto';
import type { EcsSettings } from '../../engine-provider/ecs-settings.js';
import type { FailureReason, RunSize } from '../../engine-provider/types.js';
import type { RuntimePlan } from '../docker/prepare.js';
import { taskSize } from './sizes.js';

/** ECS rejects overrides above 8192 characters; stay clear of the edge. */
const MAXIMUM_OVERRIDE_CHARACTERS = 8000;
const variable = /^[A-Za-z_][A-Za-z0-9_]{0,254}$/u;
const scratch = new Set(['/beetle/input', '/beetle/output', '/beetle/secrets']);
export type Request =
  { readonly ok: true; readonly input: RunTaskCommandInput } | { readonly ok: false; readonly reason: FailureReason };
const refuse = (reason: FailureReason): Request => ({ ok: false, reason });

/** The tags every task carries, so `reap` finds anything one installation started. */
export function taskTags(plan: RuntimePlan): Tag[] {
  const labels = plan.spec.Labels;
  return [
    ['beetle:installation', labels['dev.beetle.installation']],
    ['beetle:attempt', labels['dev.beetle.attempt']],
    ['beetle:generation', labels['dev.beetle.generation']],
    ['beetle:run', plan.name],
  ].flatMap(([key, value]) => (value === undefined ? [] : [{ key, value }]));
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
/**
 * Nothing ECS cannot express may be silently dropped: a plan that wants a staged mount, a bind, a
 * capability beyond the reporter's two or no network cannot run as a task, so it is refused here.
 */
function expressible(plan: RuntimePlan): boolean {
  const host = plan.spec.HostConfig;
  return (
    plan.reporting &&
    !plan.spec.NetworkDisabled &&
    host.Binds.length === 0 &&
    !host.Privileged &&
    host.Mounts.every((mount) => mount.Type === 'volume' && !('Source' in mount) && scratch.has(mount.Target))
  );
}
function strategy(settings: EcsSettings) {
  const provider =
    settings.capacity === 'fargate'
      ? 'FARGATE'
      : settings.capacity === 'fargate-spot'
        ? 'FARGATE_SPOT'
        : settings.capacityProvider!;
  return [{ capacityProvider: provider, weight: 1 }];
}
/**
 * The one RunTask a plan becomes. Overrides carry the task's CPU and memory, the engine container's
 * environment and command, and nothing else (decision 061). Returns a refusal before any AWS call.
 */
export function runTaskInput(plan: RuntimePlan, settings: EcsSettings): Request {
  if (!expressible(plan)) return refuse('unsupported');
  const size = taskSize(sizeOfPlan(plan), settings.capacity);
  const env = environment(plan.spec.Env);
  if (!size || !env) return refuse('invalid_input');
  if (!plan.spec.Cmd.every((argument) => typeof argument === 'string')) return refuse('invalid_input');
  const overrides = {
    cpu: String(size.cpu),
    memory: String(size.memory),
    containerOverrides: [
      {
        name: settings.container,
        cpu: size.cpu,
        memory: size.containerMemory,
        environment: env,
        ...(plan.spec.Cmd.length > 0 ? { command: [...plan.spec.Cmd] } : {}),
      },
    ],
  };
  if (JSON.stringify(overrides).length > MAXIMUM_OVERRIDE_CHARACTERS) return refuse('request_limit');
  return {
    ok: true,
    input: {
      cluster: settings.cluster,
      taskDefinition: settings.family,
      count: 1,
      startedBy: plan.name,
      // The same plan always sends the same token, so a replayed RunTask cannot start a second task.
      clientToken: createHash('sha256').update(plan.name).digest('hex').slice(0, 64),
      capacityProviderStrategy: strategy(settings),
      networkConfiguration: {
        awsvpcConfiguration: {
          subnets: [...settings.subnets],
          securityGroups: [...settings.securityGroups],
          assignPublicIp: settings.assignPublicIp ? 'ENABLED' : 'DISABLED',
        },
      },
      tags: taskTags(plan),
      overrides,
    },
  };
}
