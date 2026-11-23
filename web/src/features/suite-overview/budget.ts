import type { Budget, WorkspaceSettings } from '@beetle/contracts/api';
import type { RunValues } from '../execution-request/index.js';

/**
 * Budget fields in the units the Start run board shows; converted to API units on submit.
 * Bytes use decimal gigabytes, the same unit Settings shows for these budgets.
 */
const GB = 1_000_000_000;
export type FriendlyKey = keyof Budget;
export const friendly: readonly { key: FriendlyKey; label: string; unit: string; scale: number }[] = [
  { key: 'cpuMillis', label: 'CPUs', unit: '', scale: 1000 },
  { key: 'memoryBytes', label: 'Memory', unit: 'GB', scale: GB },
  { key: 'pids', label: 'Processes', unit: '', scale: 1 },
  { key: 'outputBytes', label: 'Output', unit: 'GB', scale: GB },
  { key: 'timeoutMs', label: 'Time limit', unit: 'min', scale: 60_000 },
];
const fieldOf = (key: FriendlyKey) => friendly.find((field) => field.key === key)!;
const trim = (value: number) => (Math.round(value * 100) / 100).toLocaleString('en-US');
/** The number alone, for example "4" for 4 GB and "4,096" for 4096 processes. */
export function toFriendly(key: FriendlyKey, value: number): string {
  return trim(value / fieldOf(key).scale);
}
/** The number with its unit, as the field shows it: "4 GB", "30 min", "2". */
export function withUnit(key: FriendlyKey, value: number): string {
  const unit = fieldOf(key).unit;
  return unit ? `${toFriendly(key, value)} ${unit}` : toFriendly(key, value);
}
/** The number in a friendly field, with an optional trailing unit and thousands commas; NaN when unreadable. */
export function parseFriendly(key: FriendlyKey, text: string): number {
  const unit = fieldOf(key).unit;
  let body = text.trim();
  if (unit && body.toLowerCase().endsWith(unit.toLowerCase())) body = body.slice(0, -unit.length).trim();
  body = body.replace(/,(?=\d{3}(?:\D|$))/g, '');
  return /^\d*\.?\d+$/.test(body) ? Number(body) : Number.NaN;
}
/** Friendly text to the API's whole-number string; leaves unparseable text for captureRequest to reject. */
export function fromFriendly(key: FriendlyKey, text: string): string {
  const number = parseFriendly(key, text);
  if (!Number.isFinite(number)) return text;
  return String(Math.round(number * fieldOf(key).scale));
}
/** The field's error when the entered value is unreadable or outside the settings range; null when it fits. */
export function budgetError(
  key: FriendlyKey,
  text: string,
  range: { minimum: number; maximum: number },
): string | null {
  const field = fieldOf(key);
  const number = parseFriendly(key, text);
  if (!Number.isFinite(number)) return 'Enter a number.';
  const value = Math.round(number * field.scale);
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
  if (value >= GB) return `${trim(value / GB)} GB`;
  if (value >= 1_000_000) return `${trim(value / 1_000_000)} MB`;
  return value >= 1000 ? `${trim(value / 1000)} KB` : `${value} bytes`;
}
export function budgetSentence(budget: Record<FriendlyKey, number>): string {
  const cpus = budget.cpuMillis / 1000;
  return [
    `${trim(cpus)} ${cpus === 1 ? 'CPU' : 'CPUs'}`,
    bytes(budget.memoryBytes),
    `${budget.pids.toLocaleString('en-US')} processes`,
    `${bytes(budget.outputBytes)} output`,
  ].join(', ');
}
export function sourceText(settings: WorkspaceSettings, workspaceName: string): string {
  const leaves = Object.values(settings.effective.runDefaults.budget);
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
