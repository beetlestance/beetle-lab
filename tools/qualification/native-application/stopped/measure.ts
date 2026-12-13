/**
 * Per-read cost of the live-history route, the one read that re-hashes the captured archive on
 * demand: wall time and the agent container's cumulative CPU across the read, next to an equal
 * read-free window just before it (the agent also supervises the running engine meanwhile).
 */
import assert from 'node:assert/strict';
import type { Run } from '@beetle/contracts/api';
import type { DockerTransport } from '../../../../agent/src/backends/docker/index.js';
import type { automaticSession } from '../compose/public.js';
import { sample } from '../load/measure.js';
import { archiveBytes, readHistory } from './history.js';

type Session = Awaited<ReturnType<typeof automaticSession>>;
export interface LiveRead {
  status: number;
  durationMs: number;
  bytes: number;
  windows: number;
  archiveBytes: number;
  readCpuNanos: number;
  quietCpuNanos: number;
  quietMs: number;
}

export const LIVE_READS = 5;

async function quietWindow(transport: DockerTransport, agent: string, ms: number) {
  const first = await sample(transport, agent);
  await new Promise((resolve) => setTimeout(resolve, ms));
  const last = await sample(transport, agent);
  assert(last.cpuNanos >= first.cpuNanos && last.at > first.at);
  return { cpuNanos: last.cpuNanos - first.cpuNanos, ms: last.at - first.at, end: last };
}

export async function liveReads(
  options: { session: Session; origin: string; run: Run; transport: DockerTransport; agent: string },
  checkpoint: (rows: LiveRead[]) => void,
): Promise<LiveRead[]> {
  const rows: LiveRead[] = [];
  for (let n = 0; n < LIVE_READS; n++) {
    const quiet = await quietWindow(options.transport, options.agent, 1000);
    const read = await readHistory(options.session, options.origin, options.run, 'live-history');
    const after = await sample(options.transport, options.agent);
    assert(after.cpuNanos >= quiet.end.cpuNanos);
    assert.equal(read.status, 200, `Live history read refused: ${read.code ?? read.status}`);
    rows.push({
      status: read.status,
      durationMs: read.durationMs,
      bytes: read.bytes,
      windows: read.history!.prefix.windows,
      archiveBytes: archiveBytes(read.history!),
      readCpuNanos: after.cpuNanos - quiet.end.cpuNanos,
      quietCpuNanos: quiet.cpuNanos,
      quietMs: Math.ceil(quiet.ms),
    });
    checkpoint(rows);
  }
  return rows;
}
