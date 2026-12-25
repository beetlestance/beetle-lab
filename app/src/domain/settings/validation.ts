import type { Budget, InstallationValues, PoolCapacity, RetentionPolicy, RunDefaults } from '@beetle/contracts/api';
import { immutableSnapshot, requireRule } from '../namespaces/index.js';
import { budgetKeys, field, poolKeys, positive, refuse } from './fields.js';
import type { BudgetKey, FieldReason } from './fields.js';

export { budgetKeys } from './fields.js';
/** CPU and memory are not here: the pool may go below those ceilings, which then apply up to the pool. */
const pooledBudgetKeys = ['pids', 'outputBytes'] as const;

/** Caller-reported current capacity; null means unknown, never an invented host size.
 * Accounting limits do not assert hard enforcement of output/storage by a runtime.
 */
export interface RuntimeCeilings {
  pool: PoolCapacity;
  perRun: Budget;
  supportedProfiles: readonly string[];
  /** The least CPU and memory the installed engines accept for one run; absent when not reported. */
  smallestRun?: Pick<PoolCapacity, 'cpuMillis' | 'memoryBytes'>;
}

export function safeInteger(value: number, minimum = 1): void {
  requireRule(positive(value, minimum));
}

export function safeSum(a: number, b: number): number {
  safeInteger(a, 0);
  safeInteger(b, 0);
  const result = a + b;
  safeInteger(result, 0);
  return result;
}

/** `path` names the retention leaf when the caller owns it. */
export function validateRetention(policy: RetentionPolicy, path?: string): void {
  if (policy.mode === 'manual') return;
  const rules = [policy.ageDays, policy.completedRunCount, policy.storageBytes];
  refuse(
    rules.some((value) => value !== undefined),
    field(path, 'rule_required'),
  );
  rules.forEach((value) => {
    if (value !== undefined) refuse(positive(value), field(path, 'out_of_range'));
  });
  if (policy.ageDays !== undefined) refuse(policy.ageDays <= 365000, field(path, 'out_of_range'));
}

/** Decision 101: days an audit entry is kept; an installation that never chose keeps it for the default. */
const AUDIT_DAYS = { default: 7, minimum: 7, maximum: 3650 };
export const auditRetentionDays = (values: Pick<InstallationValues, 'auditRetentionDays'>): number =>
  values.auditRetentionDays ?? AUDIT_DAYS.default;

/** Pointers for one budget check: the value leaf, the limit leaf, and why the value is too high. */
export interface BudgetPaths {
  value?: ((key: BudgetKey) => string | undefined) | undefined;
  limit?: ((key: BudgetKey) => string | undefined) | undefined;
  reason: FieldReason;
}

export function validateBudget(budget: Budget, ceilings: Budget, paths?: BudgetPaths): void {
  budgetKeys.forEach((key) => {
    const value = paths?.value?.(key);
    const limit = paths?.limit?.(key);
    refuse(positive(budget[key]), field(value, 'out_of_range'));
    refuse(positive(ceilings[key]), field(limit, 'out_of_range'));
    const reason = paths?.reason ?? 'out_of_range';
    refuse(budget[key] <= ceilings[key], [...field(value, reason), ...field(limit, reason)]);
  });
}

/** CPU and memory one run may use now: the smaller of the stored value and the pool. */
export function withinPool<Value extends Pick<Budget, 'cpuMillis' | 'memoryBytes'>>(
  value: Value,
  pool: Pick<PoolCapacity, 'cpuMillis' | 'memoryBytes'>,
): Value {
  return {
    ...value,
    cpuMillis: Math.min(value.cpuMillis, pool.cpuMillis),
    memoryBytes: Math.min(value.memoryBytes, pool.memoryBytes),
  };
}

/** Pointers for run defaults; absent pointers belong to a level the caller does not own. */
export interface RunDefaultPaths {
  engineProfile?: string | undefined;
  supportedProfiles?: string | undefined;
  budget?: BudgetPaths['value'];
  ceiling?: BudgetPaths['limit'];
}

export function validateRunDefaults(defaults: RunDefaults, values: InstallationValues, paths?: RunDefaultPaths): void {
  refuse(values.supportedProfiles.includes(defaults.engineProfile), [
    ...field(paths?.engineProfile, 'unsupported_profile'),
    ...field(paths?.supportedProfiles, 'unsupported_profile'),
  ]);
  // CPU and memory saved above a ceiling or the pool are limited on use, so they always pass here.
  const usable = withinPool(defaults.budget, withinPool(values.perRunCeilings, values.pool));
  validateBudget(usable, values.perRunCeilings, {
    value: paths?.budget,
    limit: paths?.ceiling,
    reason: 'above_ceiling',
  });
}

const at =
  (group: string, locate: boolean) =>
  (key: string): string | undefined =>
    locate ? `/values/${group}/${key}` : undefined;

/** Installation pointers, or none when the caller reads a descendant scope. */
export function installationPaths(locate: boolean): RunDefaultPaths {
  return {
    engineProfile: at('runDefaults', locate)('engineProfile'),
    supportedProfiles: locate ? '/values/supportedProfiles' : undefined,
    budget: at('runDefaults/budget', locate),
    ceiling: at('perRunCeilings', locate),
  };
}

function validatePool(pool: PoolCapacity, locate: boolean): void {
  const path = at('pool', locate);
  poolKeys.forEach((key) => refuse(positive(pool[key]), field(path(key), 'out_of_range')));
  refuse(positive(pool.freeSpaceReserveBytes, 0), field(path('freeSpaceReserveBytes'), 'out_of_range'));
  const total = pool.outputBytes + pool.freeSpaceReserveBytes;
  refuse(
    positive(total, 0) && total <= pool.storageBytes,
    (['outputBytes', 'freeSpaceReserveBytes', 'storageBytes'] as const).flatMap((key) =>
      field(path(key), 'above_storage'),
    ),
  );
}

function validateProfiles(profiles: readonly string[], locate: boolean): void {
  const path = locate ? '/values/supportedProfiles' : undefined;
  refuse(profiles.length >= 1 && profiles.length <= 32, field(path, 'out_of_range'));
  refuse(new Set(profiles).size === profiles.length, field(path, 'out_of_range', 'format'));
  profiles.forEach((profile) =>
    refuse(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(profile), field(path, 'out_of_range', 'format')),
  );
}

/** Durable policy invariants, independent of a momentary capacity observation.
 * `locate` names `/values` leaves in a refusal; only installation settings own them.
 */
export function validateInstallationPolicy(values: InstallationValues, locate = false): void {
  validatePool(values.pool, locate);
  const paths = installationPaths(locate);
  validateBudget(values.perRunCeilings, values.perRunCeilings, { value: paths.ceiling, reason: 'out_of_range' });
  pooledBudgetKeys.forEach((key) =>
    refuse(values.perRunCeilings[key] <= values.pool[key], [
      ...field(paths.ceiling?.(key), 'above_pool'),
      ...field(at('pool', locate)(key), 'above_pool'),
    ]),
  );
  validateProfiles(values.supportedProfiles, locate);
  validateRunDefaults(values.runDefaults, values, paths);
  validateRetention(values.retention, locate ? '/values/retention' : undefined);
  const days = auditRetentionDays(values);
  refuse(
    positive(days, AUDIT_DAYS.minimum) && days <= AUDIT_DAYS.maximum,
    field(locate ? '/values/auditRetentionDays' : undefined, 'out_of_range'),
  );
}

/** Effective settings and policy edits must still fit the current runtime. */
export function validateInstallation(
  values: InstallationValues,
  runtime: RuntimeCeilings | null,
  locate = false,
): void {
  requireRule(runtime != null, 'capacity_unavailable');
  requireRule(runtime.supportedProfiles.length >= 1 && runtime.supportedProfiles.length <= 32, 'capacity_unavailable');
  validateInstallationPolicy(values, locate);
  poolKeys.forEach((key) => {
    safeInteger(runtime.pool[key]);
    requireRule(values.pool[key] <= runtime.pool[key], 'capacity_unavailable');
  });
  safeInteger(runtime.pool.freeSpaceReserveBytes, 0);
  requireRule(values.pool.freeSpaceReserveBytes <= runtime.pool.freeSpaceReserveBytes, 'capacity_unavailable');
  validateBudget(withinPool(values.perRunCeilings, values.pool), runtime.perRun, {
    value: installationPaths(locate).ceiling,
    reason: 'above_runtime',
  });
  values.supportedProfiles.forEach((profile) =>
    requireRule(runtime.supportedProfiles.includes(profile), 'capacity_unavailable'),
  );
}

/** Setup chooses manual retention unless an explicit validated policy was supplied. */
export function installationDefaults(
  values: Omit<InstallationValues, 'retention'> & { retention?: RetentionPolicy },
): InstallationValues {
  return immutableSnapshot({ ...values, retention: values.retention ?? { mode: 'manual' } });
}

/** Inform admission that lower aggregate limits require drain, never terminate work. */
export function poolLowered(previous: PoolCapacity, next: PoolCapacity): boolean {
  return (
    poolKeys.some((key) => next[key] < previous[key]) || next.freeSpaceReserveBytes > previous.freeSpaceReserveBytes
  );
}
