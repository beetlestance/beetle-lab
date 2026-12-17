import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { IdleTracker, parseZoneTemperature, sysfsThermal } from '../../src/observation/sensors/index.js';

const signal = new AbortController().signal;
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
/** A synthetic /sys/class/thermal tree: one zone per value, plus a cooling device the reader must skip. */
async function thermalTree(zones: (string | null)[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'beetle-sysfs-'));
  roots.push(root);
  await mkdir(join(root, 'cooling_device0'));
  await writeFile(join(root, 'cooling_device0', 'cur_state'), '0\n');
  for (const [index, value] of zones.entries()) {
    await mkdir(join(root, `thermal_zone${index}`));
    if (value !== null) await writeFile(join(root, `thermal_zone${index}`, 'temp'), value);
  }
  return root;
}

it('counts the host idle only after three quiet samples, busy at once, and unmeasured as null', () => {
  const idle = new IdleTracker();
  // 25% of a 4000 mCPU daemon is 1000 mCPU; at or above it is busy.
  expect(idle.update(4000, 200, 1)).toEqual({ source: 'procfs-cpu', observedAt: 1, value: null });
  expect(idle.update(4000, 999, 2).value).toBeNull();
  expect(idle.update(4000, 0, 3).value).toBe(true);
  expect(idle.update(4000, 1000, 4).value).toBe(false);
  expect(idle.update(4000, 10, 5).value).toBe(false);
  expect(idle.update(4000, 10, 6).value).toBe(false);
  expect(idle.update(4000, 10, 7).value).toBe(true);
  // A missing reading restarts the count instead of carrying idle forward.
  expect(idle.update(4000, undefined, 8).value).toBeNull();
  expect(idle.update(4000, 10, 9).value).toBeNull();
  expect(idle.update(0, 10, 10).value).toBeNull();
  expect(idle.update(4000, -1, 11).value).toBeNull();
});

it('parses millidegree zone files inside the wire range and refuses anything else', () => {
  expect(parseZoneTemperature('45250\n')).toBe(45.25);
  expect(parseZoneTemperature('-5000')).toBe(-5);
  expect(parseZoneTemperature('301000\n')).toBeNull();
  expect(parseZoneTemperature('-101000')).toBeNull();
  expect(parseZoneTemperature('hot\n')).toBeNull();
  expect(parseZoneTemperature('')).toBeNull();
  expect(parseZoneTemperature('45 C')).toBeNull();
});

it('reports the hottest zone of a synthetic sysfs tree', async () => {
  expect(await sysfsThermal(await thermalTree(['41000\n', '67500\n', '52000\n']))(signal)).toBe(67.5);
});

it('reports no reading for a missing, empty, partial, malformed or oversized zone set, never cool', async () => {
  expect(await sysfsThermal(join(tmpdir(), 'beetle-no-such-thermal-class'))(signal)).toBeNull();
  expect(await sysfsThermal(await thermalTree([]))(signal)).toBeNull();
  expect(await sysfsThermal(await thermalTree(['41000\n', null]))(signal)).toBeNull();
  expect(await sysfsThermal(await thermalTree(['41000\n', 'n/a\n']))(signal)).toBeNull();
  expect(await sysfsThermal(await thermalTree(['4'.repeat(40)]))(signal)).toBeNull();
  const sixteen = Array.from({ length: 16 }, (_, index) => `${30_000 + index}\n`);
  expect(await sysfsThermal(await thermalTree(sixteen))(signal)).toBe(30.015);
  expect(await sysfsThermal(await thermalTree([...sixteen, '20000\n']))(signal)).toBeNull();
  const aborted = new AbortController();
  aborted.abort();
  expect(await sysfsThermal(await thermalTree(['41000\n']))(aborted.signal)).toBeNull();
});
