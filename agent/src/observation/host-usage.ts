import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Kernel counters from one read of the daemon host's procfs. */
export interface HostCounters {
  readonly cpus: number;
  /** Cumulative CPU ticks: all states, and busy (all minus idle and iowait). */
  readonly totalTicks: number;
  readonly busyTicks: number;
  readonly memoryTotalBytes: number;
  readonly memoryAvailableBytes: number;
}
export type HostCounterSource = (signal: AbortSignal) => Promise<HostCounters | null>;
/** Measured host use; CPU is absent until two comparable counter reads exist. */
export interface HostUsage {
  readonly cpuUsedMillis?: number;
  readonly memoryAvailableBytes: number;
}
const maximum = Number.MAX_SAFE_INTEGER;
const safe = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;

function cpuCounters(text: string): Pick<HostCounters, 'cpus' | 'totalTicks' | 'busyTicks'> | null {
  const lines = text.split('\n');
  const fields = lines[0]?.split(/\s+/u) ?? [];
  if (fields[0] !== 'cpu' || fields.length < 9) return null;
  // user nice system idle iowait irq softirq steal; guest time is already inside user/nice.
  const ticks = fields.slice(1, 9).map(Number);
  if (!ticks.every(safe)) return null;
  const totalTicks = ticks.reduce((sum, value) => sum + value, 0);
  const busyTicks = totalTicks - ticks[3]! - ticks[4]!;
  const cpus = lines.filter((line) => /^cpu\d+\s/u.test(line)).length;
  return safe(totalTicks) && cpus > 0 ? { cpus, totalTicks, busyTicks } : null;
}
function kibibytes(text: string, name: string): number | null {
  const match = new RegExp(`^${name}:\\s+(\\d{1,15}) kB$`, 'mu').exec(text);
  const value = match ? Number(match[1]) * 1024 : NaN;
  return safe(value) ? value : null;
}
/** Parses /proc/stat and /proc/meminfo text; anything unexpected is no reading. */
export function parseHostCounters(stat: string, meminfo: string): HostCounters | null {
  const cpu = cpuCounters(stat);
  const memoryTotalBytes = kibibytes(meminfo, 'MemTotal');
  const memoryAvailableBytes = kibibytes(meminfo, 'MemAvailable');
  if (!cpu || memoryTotalBytes === null || memoryAvailableBytes === null) return null;
  if (memoryAvailableBytes > memoryTotalBytes) return null;
  return { ...cpu, memoryTotalBytes, memoryAvailableBytes };
}
/** Reads the local kernel's procfs. Missing procfs (for example macOS) is no reading. */
export function procfsCounters(root = '/proc'): HostCounterSource {
  return async (signal) => {
    try {
      const [stat, meminfo] = await Promise.all([
        readFile(join(root, 'stat'), { encoding: 'utf8', signal }),
        readFile(join(root, 'meminfo'), { encoding: 'utf8', signal }),
      ]);
      if (stat.length > 1_048_576 || meminfo.length > 65_536) return null;
      return parseHostCounters(stat, meminfo);
    } catch {
      return null;
    }
  };
}

/**
 * Host use is published only when the kernel read describes the daemon's own host: its CPU
 * count and total memory must equal Docker info's NCPU and MemTotal exactly. CPU use is the
 * busy share between this and the previous matching read, scaled to the daemon's CPUs.
 */
export class HostUsageMeter {
  private previous: HostCounters | null = null;
  constructor(private readonly source: HostCounterSource) {}

  async measure(
    daemon: { readonly cpuMillis: number; readonly memoryBytes: number },
    signal: AbortSignal,
  ): Promise<HostUsage | null> {
    let counters: HostCounters | null;
    try {
      counters = await this.source(signal);
    } catch {
      counters = null;
    }
    const matches =
      counters !== null &&
      counters.cpus * 1000 === daemon.cpuMillis &&
      counters.memoryTotalBytes === daemon.memoryBytes;
    const previous = this.previous;
    this.previous = matches ? counters : null;
    if (!matches || counters === null) return null;
    const cpuUsedMillis = previous ? cpuUse(previous, counters) : null;
    return {
      ...(cpuUsedMillis === null ? {} : { cpuUsedMillis }),
      memoryAvailableBytes: counters.memoryAvailableBytes,
    };
  }
}
function cpuUse(before: HostCounters, after: HostCounters): number | null {
  if (before.cpus !== after.cpus) return null;
  const total = after.totalTicks - before.totalTicks;
  const busy = after.busyTicks - before.busyTicks;
  if (total <= 0 || busy < 0 || busy > total) return null;
  return Math.round((busy / total) * after.cpus * 1000);
}
