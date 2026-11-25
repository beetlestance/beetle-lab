import type { Budget, WorkspaceSettings } from '@beetle/contracts/api';
import type { RunValues } from '../execution-request/index.js';

/**
 * Budget fields in the units the Start run board shows; converted to API units on submit.
 * Bytes show the unit the value is whole in, as Settings does: 536870912 reads "512 MiB" and
 * 4000000000 reads "4 GB". Rounding a binary budget into decimal GB would submit a different
 * value, which can land above the per-run ceiling.
 */
const GB = 1_000_000_000;
const byteUnits = [
  { unit: 'GiB', scale: 1_073_741_824 },
  { unit: 'GB', scale: GB },
  { unit: 'MiB', scale: 1_048_576 },
  { unit: 'MB', scale: 1_000_000 },
  { unit: 'KiB', scale: 1024 },
  { unit: 'KB', scale: 1000 },
] as const;
export type FriendlyKey = keyof Budget;
const allFields: readonly { key: FriendlyKey; label: string; unit: string; scale: number }[] = [
  { key: 'cpuMillis', label: 'CPUs', unit: '', scale: 1000 },
  { key: 'memoryBytes', label: 'Memory', unit: 'GB', scale: GB },
  { key: 'pids', label: 'Processes', unit: '', scale: 1 },
  { key: 'outputBytes', label: 'Output', unit: 'GB', scale: GB },
  { key: 'timeoutMs', label: 'Time limit', unit: 'min', scale: 60_000 },
];
/** Decision 036: CPU and memory are sized by Beetle, so a run only changes these limits. */
export const friendly = allFields.filter((field) => field.key !== 'cpuMillis' && field.key !== 'memoryBytes');
const fieldOf = (key: FriendlyKey) => allFields.find((field) => field.key === key)!;
const trim = (value: number) => (Math.round(value * 100) / 100).toLocaleString('en-US');
/** The unit a value is shown in: for bytes, the largest unit it is whole in. */
function unitOf(key: FriendlyKey, value: number): { unit: string; scale: number } {
  const field = fieldOf(key);
  if (field.unit !== 'GB' || value === 0) return field;
  return byteUnits.find((candidate) => value >= candidate.scale && value % candidate.scale === 0) ?? field;
}
/** The number alone, for example "4" for 4 GB and "4,096" for 4096 processes. */
export function toFriendly(key: FriendlyKey, value: number): string {
  return trim(value / unitOf(key, value).scale);
}
/** The number with its unit, as the field shows it: "4 GB", "512 MiB", "30 min", "2". */
export function withUnit(key: FriendlyKey, value: number): string {
  const unit = unitOf(key, value).unit;
  return unit ? `${toFriendly(key, value)} ${unit}` : toFriendly(key, value);
}
/** The text's number and the scale its unit names; a bare number uses the field's own unit. */
function readFriendly(key: FriendlyKey, text: string): { number: number; scale: number } {
  const field = fieldOf(key);
  let body = text.trim();
  let scale = field.scale;
  const units = field.unit === 'GB' ? byteUnits : field.unit ? [field] : [];
  const suffix = units.find((candidate) => body.toLowerCase().endsWith(candidate.unit.toLowerCase()));
  if (suffix) {
    body = body.slice(0, -suffix.unit.length).trim();
    scale = suffix.scale;
  }
  body = body.replace(/,(?=\d{3}(?:\D|$))/g, '');
  return { number: /^\d*\.?\d+$/.test(body) ? Number(body) : Number.NaN, scale };
}
/** The number in a friendly field, with an optional trailing unit and thousands commas; NaN when unreadable. */
export function parseFriendly(key: FriendlyKey, text: string): number {
  return readFriendly(key, text).number;
}
/** Friendly text to the API's whole-number string; leaves unparseable text for captureRequest to reject. */
export function fromFriendly(key: FriendlyKey, text: string): string {
  const { number, scale } = readFriendly(key, text);
  if (!Number.isFinite(number)) return text;
  return String(Math.round(number * scale));
}
/** The field's error when the entered value is unreadable or outside the settings range; null when it fits. */
export function budgetError(
  key: FriendlyKey,
  text: string,
  range: { minimum: number; maximum: number },
): string | null {
  const { number, scale } = readFriendly(key, text);
  if (!Number.isFinite(number)) return 'Enter a number.';
  const value = Math.round(number * scale);
  if (value > range.maximum) return `Over budget: the limit is ${amount(key, range.maximum)}.`;
  if (value < range.minimum)
    return toFriendly(key, range.minimum) === '0'
      ? 'Enter a value above 0.'
      : `Enter at least ${amount(key, range.minimum)}.`;
  return null;
}
/** "8 GB", "30 min", "8 CPUs", "4,096 processes". */
function amount(key: FriendlyKey, value: number): string {
  const field = fieldOf(key);
  if (field.unit) return withUnit(key, value);
  return `${toFriendly(key, value)} ${field.label === 'CPUs' ? 'CPUs' : field.label.toLowerCase()}`;
}
export function bytes(value: number): string {
  const whole = unitOf('memoryBytes', value);
  if (whole.scale !== GB && value % whole.scale === 0 && value >= whole.scale)
    return `${value / whole.scale} ${whole.unit}`;
  if (value >= GB) return `${trim(value / GB)} GB`;
  if (value >= 1_000_000) return `${trim(value / 1_000_000)} MB`;
  return value >= 1000 ? `${trim(value / 1000)} KB` : `${value} bytes`;
}
export function budgetSentence(budget: Record<FriendlyKey, number>): string {
  return [`${budget.pids.toLocaleString('en-US')} processes`, `${bytes(budget.outputBytes)} output`].join(', ');
}
export function sourceText(settings: WorkspaceSettings, workspaceName: string): string {
  const all = settings.effective.runDefaults.budget;
  const leaves = friendly.map((field) => all[field.key]);
  const kinds = new Set(leaves.map((leaf) => leaf.source.kind));
  if (kinds.size !== 1) return 'from workspace, organization and installation settings';
  const kind = [...kinds][0];
  return kind === 'workspace'
    ? `from ${workspaceName}`
    : kind === 'organization'
      ? 'from the organization'
      : 'from installation defaults';
}
export function defaultBudget(settings: WorkspaceSettings): Record<FriendlyKey, number> {
  const leaves = settings.effective.runDefaults.budget;
  return {
    cpuMillis: leaves.cpuMillis.value,
    memoryBytes: leaves.memoryBytes.value,
    pids: leaves.pids.value,
    timeoutMs: leaves.timeoutMs.value,
    outputBytes: leaves.outputBytes.value,
  };
}
/** "30-minute", "90-second", "2-hour". */
export function limitText(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}-hour`;
  if (ms % 60_000 === 0) return `${ms / 60_000}-minute`;
  return `${Math.round(ms / 1000)}-second`;
}
export function friendlyValues(values: RunValues): Record<FriendlyKey, string> {
  const result = {} as Record<FriendlyKey, string>;
  for (const field of friendly) {
    const number = Number(values.budget[field.key]);
    result[field.key] = Number.isFinite(number) ? withUnit(field.key, number) : values.budget[field.key];
  }
  return result;
}
