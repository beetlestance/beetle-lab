import { SemanticError } from '../namespaces/index.js';
import type { SemanticField } from '../namespaces/index.js';

export const budgetKeys = ['cpuMillis', 'memoryBytes', 'pids', 'timeoutMs', 'outputBytes'] as const;
export const poolKeys = ['cpuMillis', 'memoryBytes', 'pids', 'outputBytes', 'concurrency', 'storageBytes'] as const;
export type BudgetKey = (typeof budgetKeys)[number];
export type FieldReason = NonNullable<SemanticField['reason']>;
type SettingsField = SemanticField & { reason: FieldReason; code: 'range' | 'format' };
/** `/values` on installation settings, `/overrides` on organization and workspace settings. */
export type SettingsRoot = '/values' | '/overrides';

const reasons: readonly FieldReason[] = [
  'out_of_range',
  'above_ceiling',
  'above_pool',
  'above_storage',
  'above_runtime',
  'unsupported_profile',
  'rule_required',
  'below_smallest_run',
];
const leaves = (root: SettingsRoot) => [
  `${root}/runDefaults/engineProfile`,
  ...budgetKeys.map((key) => `${root}/runDefaults/budget/${key}`),
  `${root}/retention`,
];
/** Every pointer a settings refusal may name: leaves of the settings resource, never request text. */
const paths: ReadonlySet<string> = new Set([
  ...[...poolKeys, 'freeSpaceReserveBytes'].map((key) => `/values/pool/${key}`),
  ...budgetKeys.map((key) => `/values/perRunCeilings/${key}`),
  '/values/supportedProfiles',
  '/values/auditRetentionDays',
  ...leaves('/values'),
  ...leaves('/overrides'),
  '/overrides/capacity/cpuMillis',
  '/overrides/capacity/memoryBytes',
]);
const MAX_FIELDS = 16;

export function field(path: string | undefined, reason: FieldReason, code: 'range' | 'format' = 'range') {
  return path === undefined ? [] : [{ path, code, reason } satisfies SemanticField];
}

/** Like requireRule(invalid_value), naming the offending settings leaves. */
export function refuse(condition: boolean, fields: readonly SemanticField[] = []): asserts condition {
  if (!condition) throw new SemanticError('invalid_value', undefined, fields.slice(0, MAX_FIELDS));
}

export function positive(value: number, minimum = 1): boolean {
  return Number.isSafeInteger(value) && value >= minimum;
}

function settingsField(value: unknown): value is SettingsField {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const keys = Object.keys(item);
  return (
    keys.length === 3 &&
    typeof item.path === 'string' &&
    paths.has(item.path) &&
    (item.code === 'range' || item.code === 'format') &&
    reasons.includes(item.reason as FieldReason)
  );
}

/** A bounded copy of closed settings field pointers; anything else becomes no fields at all. */
export function checkedSettingsFields(input: unknown): SettingsField[] {
  if (!Array.isArray(input) || input.length > MAX_FIELDS || !input.every(settingsField)) return [];
  return input.map(({ path, code, reason }) => ({ path, code, reason }));
}
