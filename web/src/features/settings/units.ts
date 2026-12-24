import type { Budget, PoolCapacity } from '@beetle/contracts/api';

/** A numeric setting shown in a friendly unit and stored as a whole number of base units. */
export interface Unit {
  /** Shown after the field: min, GB, CPUs. */
  label: string;
  /** Base units per display unit, for example 60000 milliseconds per minute. */
  factor: number;
}

export const units = {
  minutes: { label: 'min', factor: 60_000 },
  gigabytes: { label: 'GB', factor: 1_000_000_000 },
  cpus: { label: 'CPUs', factor: 1000 },
  procs: { label: 'procs', factor: 1 },
  runs: { label: 'runs', factor: 1 },
  days: { label: 'days', factor: 1 },
} satisfies Record<string, Unit>;

export interface NumericCopy {
  label: string;
  help: string;
  unit: Unit;
}

/** Per-run budget rows, in the board's order. */
export const budgetCopy: Record<keyof Budget, NumericCopy> = {
  timeoutMs: {
    label: 'Default run time',
    help: 'What a run gets when it names no time. A longer load plan gets the time it needs.',
    unit: units.minutes,
  },
  memoryBytes: {
    label: 'Memory per run',
    help: 'A run that goes over is stopped and marked out of memory.',
    unit: units.gigabytes,
  },
  cpuMillis: { label: 'CPU per run', help: 'At this limit k6 is slowed down, not stopped.', unit: units.cpus },
  pids: { label: 'Processes per run', help: 'Stops a runaway engine from forking without end.', unit: units.procs },
  outputBytes: {
    label: 'Output per run',
    help: 'Metrics, logs and target samples one run may write. A full chart history ends early; other output past this stops the run.',
    unit: units.gigabytes,
  },
};
export const budgetOrder = ['timeoutMs', 'memoryBytes', 'cpuMillis', 'pids', 'outputBytes'] as const;

/** Shared capacity rows (Settings / Installation / Capacity). */
export const poolCopy: Record<keyof PoolCapacity, NumericCopy> = {
  concurrency: {
    label: 'Runs at once',
    help: 'More runs wait in the queue. A value above what the host reports is refused.',
    unit: units.runs,
  },
  memoryBytes: {
    label: 'Memory for all runs',
    help: 'Shared by running runs. Lowering it never stops running work; queued runs that reserved more are cancelled.',
    unit: units.gigabytes,
  },
  cpuMillis: {
    label: 'CPU for all runs',
    help: 'Shared by running runs. Lowering it never stops running work; queued runs that reserved more are cancelled.',
    unit: units.cpus,
  },
  pids: { label: 'Processes for all runs', help: 'Shared by running runs.', unit: units.procs },
  outputBytes: {
    label: 'Output for all runs',
    help: 'Space running runs may write to at once.',
    unit: units.gigabytes,
  },
  storageBytes: { label: 'Storage kept for results', help: 'Finished results and artifacts.', unit: units.gigabytes },
  freeSpaceReserveBytes: {
    label: 'Disk always left free',
    help: 'Kept free for the host; results never use it.',
    unit: units.gigabytes,
  },
};
export const poolOrder = [
  'concurrency',
  'memoryBytes',
  'cpuMillis',
  'pids',
  'outputBytes',
  'storageBytes',
  'freeSpaceReserveBytes',
] as const;

/** Organization capacity rows (decision 036): every run of the organization shares these. */
export type CapacityKey = 'cpuMillis' | 'memoryBytes';
export const capacityOrder: readonly CapacityKey[] = ['cpuMillis', 'memoryBytes'];
export const capacityCopy: Record<CapacityKey, NumericCopy> = {
  cpuMillis: {
    label: 'CPU for this organization',
    help: 'Shared by its running runs. Beetle sizes each run from its suite’s recent runs within it.',
    unit: units.cpus,
  },
  memoryBytes: {
    label: 'Memory for this organization',
    help: 'Shared by its running runs. A run that goes over its own size is stopped and marked out of memory.',
    unit: units.gigabytes,
  },
};

/** Per-run ceilings: the most any level may set for one run. */
const ceilingLabels: Record<keyof Budget, string> = {
  timeoutMs: 'Longest run any level may set',
  memoryBytes: 'Most memory per run',
  cpuMillis: 'Most CPU per run',
  pids: 'Most processes per run',
  outputBytes: 'Most output per run',
};
export const ceilingCopy = Object.fromEntries(
  budgetOrder.map((key) => [
    key,
    { ...budgetCopy[key], label: ceilingLabels[key], help: 'No level can set a per-run value above this.' },
  ]),
) as Record<keyof Budget, NumericCopy>;

const GIB = 1_073_741_824;
const MIB = 1_048_576;
/**
 * Byte rows show the unit the value is whole in, so 536870912 reads "512 MiB", not
 * "0.536871 GB". The unit follows the saved value, so it stays put while a row is edited.
 */
export function displayUnit(base: number, unit: Unit): Unit {
  if (unit !== units.gigabytes || base === 0) return unit;
  if (base % GIB === 0) return { label: 'GiB', factor: GIB };
  if (base % 1_000_000_000 === 0) return unit;
  if (base % MIB === 0) return { label: 'MiB', factor: MIB };
  if (base % 1_000_000 === 0) return { label: 'MB', factor: 1_000_000 };
  return unit;
}

const plain = new Intl.NumberFormat('en-US', { useGrouping: false, maximumSignificantDigits: 6 });
/**
 * Exact display: whole numbers stay whole; other values keep up to six significant digits,
 * always as a plain decimal (1 byte in GB is 0.000000001, never 1e-9).
 */
export function toUnit(base: number, unit: Unit): string {
  const value = base / unit.factor;
  return Number.isInteger(value) ? String(value) : plain.format(value);
}

/**
 * Parses a canonical decimal in the display unit into whole base units, exactly (BigInt).
 * Returns undefined when the text is not a canonical decimal or the result is not whole.
 */
export function fromUnit(text: string, unit: Unit): number | undefined {
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(text);
  if (!match) return undefined;
  const fraction = match[2] ?? '';
  const scale = 10n ** BigInt(fraction.length);
  const numerator = (BigInt(match[1]!) * scale + BigInt(fraction || '0')) * BigInt(unit.factor);
  if (numerator % scale !== 0n) return undefined;
  const base = numerator / scale;
  return base <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(base) : undefined;
}

const byteLabels = new Set(['GB', 'GiB', 'MB', 'MiB']);
const byteSteps: readonly [number, string][] = [
  [GIB, 'GiB'],
  [1_000_000_000, 'GB'],
  [MIB, 'MiB'],
  [1_000_000, 'MB'],
  [1024, 'KiB'],
];
/** A byte count in the largest unit it is whole in: 1 byte, 1 KiB, 512 MiB, 1 GiB. */
export function bytesBound(base: number): string {
  if (base === 0) return '0 bytes';
  const step = byteSteps.find(([factor]) => base % factor === 0);
  if (step) return `${base / step[0]} ${step[1]}`;
  return base === 1 ? '1 byte' : `${base} bytes`;
}

/**
 * "Must be from 1 byte to 512 MiB, the installation’s most memory per run." — `source` names
 * where the maximum comes from; without one the range is this level's own.
 */
export function rangeText(minimum: number, maximum: number, unit: Unit, source?: string): string {
  const range = byteLabels.has(unit.label)
    ? `from ${bytesBound(minimum)} to ${bytesBound(maximum)}`
    : `${unit.factor === 1 ? 'a whole number ' : ''}from ${toUnit(minimum, unit)} to ${toUnit(maximum, unit)} ${unit.label}`;
  return source ? `Must be ${range}, ${source}.` : `Must be ${range}. That is the range allowed here.`;
}
