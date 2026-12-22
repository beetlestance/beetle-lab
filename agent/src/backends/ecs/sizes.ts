import type { RunSize } from '../../engine-provider/types.js';
import type { EcsSettings } from '../../engine-provider/ecs-settings.js';

const MIB = 1_048_576;
/** Fargate's task sizes: CPU units and the memory (MiB) each allows, as `[from, to, step]`. */
const FARGATE: ReadonlyArray<readonly [number, number, number, number]> = [
  [256, 512, 2048, 512],
  [512, 1024, 4096, 1024],
  [1024, 2048, 8192, 1024],
  [2048, 4096, 16_384, 1024],
  [4096, 8192, 30_720, 1024],
  [8192, 16_384, 61_440, 4096],
  [16_384, 32_768, 122_880, 8192],
];
export interface TaskSize {
  /** ECS task CPU units and memory in MiB, as the RunTask overrides carry them. */
  readonly cpu: number;
  readonly memory: number;
  /** The container's own hard limit, exactly what admission granted (rounded up to a whole MiB). */
  readonly containerMemory: number;
}
const units = (cpuMillis: number): number => Math.ceil((cpuMillis * 1024) / 1000);
const mebibytes = (bytes: number): number => Math.ceil(bytes / MIB);
function fargate(cpu: number, memory: number): TaskSize | undefined {
  for (const [size, least, most, step] of FARGATE) {
    if (size < cpu || memory > most) continue;
    const rounded = Math.max(least, Math.ceil(memory / step) * step);
    if (rounded <= most) return { cpu: size, memory: rounded, containerMemory: memory };
  }
  return undefined;
}
/** The task size for a run: the smallest Fargate size that holds it, or the exact request on EC2; undefined if none. */
export function taskSize(size: RunSize, capacity: EcsSettings['capacity']): TaskSize | undefined {
  const cpu = Math.max(2, units(size.cpuMillis));
  const memory = Math.max(6, mebibytes(size.memoryBytes));
  if (!Number.isSafeInteger(cpu) || !Number.isSafeInteger(memory)) return undefined;
  return capacity === 'ec2' ? { cpu, memory, containerMemory: memory } : fargate(cpu, memory);
}
