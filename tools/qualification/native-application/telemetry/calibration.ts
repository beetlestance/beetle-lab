import assert from 'node:assert/strict';
import { open } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
/**
 * Fixed CPU-bound host calibration (decision 062). One worker thread chains SHA-256 over a fixed
 * 64 KiB block: native hashing, no I/O, no allocation beyond one digest per round, a working set
 * that fits a core's cache, and a digest that proves the same work ran. Three timed segments of
 * 4096 rounds follow an untimed warm-up; the median segment absorbs one brief interruption, so
 * only a slowdown lasting most of the calibration moves it.
 */
export const calibrationWork = { algorithm: 'sha256', blockBytes: 65536, warmupRounds: 512, segmentRounds: 4096 };
export const calibrationDigest = 'a32171af662f55ccab4e76e3844a67c511c6709ea0a2eca5518b2e38052c24de';
const source = `const { parentPort, workerData } = require('node:worker_threads');
const { createHash } = require('node:crypto');
const block = Buffer.alloc(workerData.blockBytes);
for (let i = 0; i < block.length; i++) block[i] = (i * 31 + 7) & 255;
const chain = (rounds) => {
  let digest = Buffer.alloc(32);
  for (let round = 0; round < rounds; round++) digest = createHash('sha256').update(digest).update(block).digest();
  return digest.toString('hex');
};
chain(workerData.warmupRounds);
const cpu = typeof process.threadCpuUsage === 'function' ? process.threadCpuUsage() : null;
const segments = [];
const digests = [];
for (let n = 0; n < 3; n++) {
  const started = performance.now();
  digests.push(chain(workerData.segmentRounds));
  segments.push(performance.now() - started);
}
const used = cpu ? process.threadCpuUsage(cpu) : null;
parentPort.postMessage({ segments, digests, cpuMicros: used ? used.user + used.system : null });`;
function positive(value: unknown, maximum: number) {
  assert(typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= maximum);
  return value;
}
function measured(message: unknown) {
  assert(typeof message === 'object' && message !== null);
  const value = message as Record<string, unknown>;
  assert(Array.isArray(value.segments) && value.segments.length === 3);
  assert(Array.isArray(value.digests) && value.digests.every((digest) => digest === calibrationDigest));
  const segmentsMs = value.segments.map((segment) => Math.round(positive(segment, 10000) * 1000) / 1000);
  const durationMs = [...segmentsMs].sort((a, b) => a - b)[1]!;
  const threadCpuMs = value.cpuMicros === null ? null : Math.round(positive(value.cpuMicros, 6e7)) / 1000;
  return { durationMs, segmentsMs, threadCpuMs };
}
export type Calibration = ReturnType<typeof measured>;
/** Runs the workload in a fresh worker; the caller's event loop stays free. */
export async function calibrate(timeoutMs = 30000): Promise<Calibration> {
  const worker = new Worker(source, { eval: true, workerData: calibrationWork });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const message = await new Promise<unknown>((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Calibration deadline')), timeoutMs);
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => reject(Error('Calibration worker exited ' + code)));
    });
    return measured(message);
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}
/** Report-only: the VM's steal ticks from the aggregate cpu line, or null when unavailable. */
export function stealTicks(stat: string) {
  const line = stat.split('\n', 1)[0] ?? '';
  const fields = line.trim().split(/\s+/);
  if (fields[0] !== 'cpu' || fields.length < 9) return null;
  const value = Number(fields[8]);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
/** Reads only the first 4 KiB: the aggregate cpu line comes first. */
export async function readSteal(path = '/proc/stat') {
  try {
    const file = await open(path, 'r');
    try {
      const buffer = Buffer.alloc(4096);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      return stealTicks(buffer.subarray(0, bytesRead).toString('utf8'));
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
export function stealDelta(before: number | null, after: number | null) {
  return before === null || after === null || after < before ? null : after - before;
}
