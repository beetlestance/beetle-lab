import { opendir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const THERMAL_SOURCE = 'sysfs-thermal';
/** More zones than this, and the reading is unknown rather than the hottest of a subset. */
export const MAX_THERMAL_ZONES = 16;
/** Directory entries read before giving up; the thermal class also lists cooling devices. */
const MAX_ENTRIES = 256;
const MAX_TEMP_BYTES = 32;
/** Hottest zone in degrees Celsius, or null when no complete reading exists. */
export type ThermalSource = (signal: AbortSignal) => Promise<number | null>;

/** Parses one `temp` file (millidegrees Celsius); anything outside the wire's range is no reading. */
export function parseZoneTemperature(text: string): number | null {
  const match = /^(-?\d{1,7})\n?$/u.exec(text);
  if (!match) return null;
  const celsius = Number(match[1]) / 1000;
  return celsius >= -100 && celsius <= 300 ? celsius : null;
}

async function zoneNames(root: string, signal: AbortSignal): Promise<string[] | null> {
  const directory = await opendir(root, { bufferSize: 32 });
  const zones: string[] = [];
  let entries = 0;
  try {
    for await (const entry of directory) {
      if (signal.aborted || ++entries > MAX_ENTRIES) return null;
      if (/^thermal_zone\d{1,4}$/u.test(entry.name)) zones.push(entry.name);
      if (zones.length > MAX_THERMAL_ZONES) return null;
    }
  } finally {
    await directory.close().catch(() => undefined);
  }
  return zones;
}
async function zoneTemperature(root: string, zone: string, signal: AbortSignal): Promise<number | null> {
  const text = await readFile(join(root, zone, 'temp'), { encoding: 'utf8', signal });
  return text.length > MAX_TEMP_BYTES ? null : parseZoneTemperature(text);
}

/**
 * Reads the hottest of at most 16 thermal zones. A missing class directory, no zones, more zones
 * than the bound, or any unreadable or malformed zone is no reading: a partial set could hide the
 * hot zone, so it never reports cool.
 */
export function sysfsThermal(root = '/sys/class/thermal'): ThermalSource {
  return async (signal) => {
    try {
      const zones = await zoneNames(root, signal);
      if (!zones || zones.length === 0) return null;
      const readings = await Promise.all(zones.map((zone) => zoneTemperature(root, zone, signal)));
      if (signal.aborted || readings.some((reading) => reading === null)) return null;
      return Math.max(...(readings as number[]));
    } catch {
      return null;
    }
  };
}
