import { ENGINE_LINK_LOST_EXIT } from '@beetle/contracts/engine-link';
import type { EngineStatus } from '../../engine-provider/types.js';

/** The parts of a Pod and a Job this provider reads. */
export interface Pod {
  metadata?: { name?: string; uid?: string; deletionTimestamp?: string; creationTimestamp?: string };
  status?: {
    phase?: string;
    reason?: string;
    conditions?: { type?: string; status?: string }[];
    containerStatuses?: {
      name?: string;
      state?: { terminated?: { exitCode?: number; reason?: string }; waiting?: { reason?: string } };
    }[];
  };
}
export interface Job {
  metadata?: { uid?: string; deletionTimestamp?: string; creationTimestamp?: string };
  spec?: { suspend?: boolean };
  status?: { active?: number; conditions?: { type?: string; status?: string }[] };
}
/** A pod that cannot pull its image or build its container for this long never runs: the engine is lost. */
export const STUCK_AFTER_MS = 120_000;
const STUCK = new Set(['ImagePullBackOff', 'ErrImagePull', 'InvalidImageName', 'CreateContainerConfigError']);
/** Status reasons the platform gives a pod it ended: eviction, node loss, shutdown, preemption. */
const ENDED_BY_PLATFORM =
  /^(?:Evicted|NodeLost|Shutdown|Terminated|Preempting|NodeAffinity|UnexpectedAdmissionError)$/u;

const lost = (id: string): EngineStatus => ({ id, state: 'exited', exitCode: ENGINE_LINK_LOST_EXIT, oomKilled: false });
const running = (id: string): EngineStatus => ({ id, state: 'running', exitCode: null, oomKilled: false });
function engine(pod: Pod, name: string) {
  const all = pod.status?.containerStatuses ?? [];
  return all.find((item) => item.name === name) ?? all[0];
}
const condition = (value: { type?: string; status?: string }[] | undefined, type: string): boolean =>
  value?.some((item) => item.type === type && item.status === 'True') ?? false;

/** True when the platform, not the engine or an operator action through Lab, ended the pod. */
export function endedByPlatform(pod: Pod, stopRequested: boolean): boolean {
  if (pod.metadata?.deletionTimestamp && !stopRequested) return true;
  if (condition(pod.status?.conditions, 'DisruptionTarget')) return true;
  const reason = pod.status?.reason;
  return pod.status?.phase === 'Failed' && reason !== undefined && ENDED_BY_PLATFORM.test(reason);
}
/** The engine container's last word, when it has one: its exit and whether the kernel killed it for memory. */
export function terminated(pod: Pod, container: string): { exitCode: number; oomKilled: boolean } | undefined {
  const end = engine(pod, container)?.state?.terminated;
  if (!end || typeof end.exitCode !== 'number') return undefined;
  return { exitCode: end.exitCode, oomKilled: end.reason === 'OOMKilled' };
}
export function stuck(pod: Pod, container: string, now: number): boolean {
  const reason = engine(pod, container)?.state?.waiting?.reason;
  return reason !== undefined && STUCK.has(reason) && older(pod.metadata?.creationTimestamp, now);
}
/**
 * One pod as the engine status the supervisor settles on (decision 075). Every state before the engine
 * container ends is `running`: the platform holds the run and the engine's own reporting says more.
 * A pod the platform ended, or one that never started, is reported with the reporter's lost exit code, so
 * the run closes `runtime_lost`; an `OOMKilled` container is the OOM evidence Docker gives as a flag.
 */
export function statusOf(pod: Pod, name: string, container: string, stopRequested: boolean, now: number): EngineStatus {
  const end = terminated(pod, container);
  if (end?.oomKilled) return { id: name, state: 'exited', exitCode: end.exitCode, oomKilled: true };
  if (endedByPlatform(pod, stopRequested) || stuck(pod, container, now)) return lost(name);
  if (end) return { id: name, state: 'exited', exitCode: end.exitCode, oomKilled: false };
  // A pod that failed or was deleted with no container status (a node that went away) is a lost engine, once draining is over.
  const phase = pod.status?.phase;
  if ((phase === 'Failed' || phase === 'Succeeded') && !stopRequested) return lost(name);
  return running(name);
}
/**
 * A Job with no pod: failed, suspended (Lab does that only to fence a lost run) or being deleted reads lost, complete
 * reads clean, and a Job that has had no pod for too long (admission refused it, or no node fits) reads lost.
 */
export function statusOfJob(job: Job, name: string, now: number): EngineStatus {
  if (failedJob(job)) return lost(name);
  if (condition(job.status?.conditions, 'Complete'))
    return { id: name, state: 'exited', exitCode: 0, oomKilled: false };
  return job.status?.active || !older(job.metadata?.creationTimestamp, now) ? running(name) : lost(name);
}
const failedJob = (job: Job): boolean =>
  condition(job.status?.conditions, 'Failed') || Boolean(job.metadata?.deletionTimestamp) || job.spec?.suspend === true;
const older = (timestamp: string | undefined, now: number): boolean =>
  now - Date.parse(timestamp ?? '') > STUCK_AFTER_MS;
export { lost, running };
