import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { DockerTransport } from '../../../../agent/src/backends/docker/index.js';
import { sample } from '../load/measure.js';
export interface Point {
  readonly at: number;
  readonly cpuNanos: number;
  readonly memoryBytes: number;
}
export const maximumPoints = 128;

/**
 * Engine usage from one-shot Docker stats. The CPU counter is cumulative from container
 * start, so its largest reading is the best lower bound even when the first sample came late;
 * the final second before exit is not seen. A stopped container reports zero and is ignored.
 */
export function engineUsage(points: readonly Point[]) {
  const live = points.filter((point) => point.cpuNanos > 0);
  if (live.length === 0) return null;
  return {
    samples: live.length,
    cpuMs: Math.max(...live.map((point) => point.cpuNanos)) / 1e6,
    peakMemoryBytes: Math.max(...live.map((point) => point.memoryBytes)),
  };
}

/** A running control container's CPU over the sampled window; a counter decrease is unknown. */
export function controlUsage(points: readonly Point[]) {
  if (points.length < 2) return null;
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    if (current.at <= previous.at || current.cpuNanos < previous.cpuNanos) return null;
  }
  const first = points[0]!;
  const last = points.at(-1)!;
  return {
    samples: points.length,
    windowMs: last.at - first.at,
    cpuMs: (last.cpuNanos - first.cpuNanos) / 1e6,
    peakMemoryBytes: Math.max(...points.map((point) => point.memoryBytes)),
  };
}

/** Sum of the three control containers' CPU; unknown when any of them is unknown. */
export function controlTotal(usages: readonly (ReturnType<typeof controlUsage> | undefined)[]): number | null {
  let total = 0;
  for (const usage of usages) {
    if (!usage) return null;
    total += usage.cpuMs;
  }
  return total;
}

/**
 * One stats read per watched container per interval, outside the containers. At most
 * `maximumPoints` per container; failed reads are counted, never invented.
 */
export function startSampler(transport: DockerTransport, intervalMs = 1000) {
  const watched = new Map<string, Point[]>();
  let misses = 0;
  let truncated = false;
  let stopped = false;
  const tick = async (id: string, points: Point[]) => {
    if (points.length >= maximumPoints) {
      truncated = true;
      return;
    }
    try {
      const read = await sample(transport, id);
      points.push({ at: read.at, cpuNanos: read.cpuNanos, memoryBytes: read.memoryBytes });
    } catch {
      misses++;
    }
  };
  const loop = (async () => {
    while (!stopped) {
      const started = performance.now();
      await Promise.all([...watched].map(([id, points]) => tick(id, points)));
      await delay(Math.max(0, intervalMs - (performance.now() - started)));
    }
  })();
  return {
    add(id: string) {
      assert(/^[a-f0-9]{64}$/.test(id) && watched.size < 8);
      if (!watched.has(id)) watched.set(id, []);
    },
    async stop() {
      stopped = true;
      await loop;
      return { points: new Map(watched), misses, truncated };
    },
  };
}
export type Sampler = ReturnType<typeof startSampler>;
