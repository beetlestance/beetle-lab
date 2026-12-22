import type { Task } from '@aws-sdk/client-ecs';
import { ENGINE_LINK_LOST_EXIT } from '@beetle/contracts/engine-link';
import type { EngineStatus } from '../../engine-provider/types.js';

/** Stop codes that mean someone asked for the stop, or the engine itself finished. */
const DELIBERATE = new Set(['UserInitiated', 'EssentialContainerExited']);
const SETTLED = new Set(['STOPPED', 'DEPROVISIONING']);
const DOWN = 'STOPPED';
/** ECS words an out-of-memory kill in the container's reason (`OutOfMemoryError: Container killed due to memory usage`). */
const OUT_OF_MEMORY = /out\s?of\s?memory|OOM/iu;

function container(task: Task, name: string) {
  const containers = task.containers ?? [];
  return containers.find((value) => value.name === name) ?? containers[0];
}
/** True when the platform, not the engine or the operator, ended the task: Spot, host loss, a start that never happened. */
export function lostByPlatform(task: Task): boolean {
  return task.stopCode !== undefined && !DELIBERATE.has(task.stopCode);
}
export function active(task: Task): boolean {
  return task.lastStatus !== undefined && !SETTLED.has(task.lastStatus);
}
/**
 * One task as the engine status the supervisor settles on (decision 075). Every state before
 * STOPPED is `running`: the platform holds the run and the engine's own reporting says more.
 * A task the platform ended is reported with the reporter's lost exit code, so it closes
 * `runtime_lost`; an out-of-memory container reason is the OOM evidence Docker gives as a flag.
 */
export function statusOf(task: Task, name: string, containerName: string): EngineStatus {
  if (task.lastStatus !== DOWN) return { id: name, state: 'running', exitCode: null, oomKilled: false };
  const engine = container(task, containerName);
  const oomKilled = engine?.reason !== undefined && OUT_OF_MEMORY.test(engine.reason);
  const reported = engine?.exitCode ?? null;
  const exitCode = lostByPlatform(task) && !oomKilled ? ENGINE_LINK_LOST_EXIT : reported;
  return { id: name, state: 'exited', exitCode, oomKilled };
}
/** A task is the run's when it was started by the plan's name and carries its attempt tag. */
export function belongsTo(task: Task, name: string): boolean {
  return task.startedBy === name;
}
