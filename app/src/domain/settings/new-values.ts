// Values a change sets must fit the pool now; values saved before it are kept and limited on use.
import type { InstallationValues, ScopedOverrides } from '@beetle/contracts/api';
import { capacityKeys } from './capacity.js';
import type { CapacityKey } from './capacity.js';
import { field, refuse } from './fields.js';
import type { RuntimeCeilings } from './validation.js';

type Smallest = RuntimeCeilings['smallestRun'];
const changed = (value: number | undefined, previous: number | undefined): value is number =>
  value !== undefined && value !== previous;

function budgetValue(path: string, value: number, limits: { pool: number; ceiling: number }): void {
  refuse(value <= limits.pool, field(path, 'above_pool'));
  refuse(value <= limits.ceiling, field(path, 'above_ceiling'));
}

/** A lowered ceiling must still hold the run default that is shown now, not a larger one saved earlier. */
function loweredCeiling(previous: InstallationValues, next: InstallationValues, key: CapacityKey): void {
  const ceiling = next.perRunCeilings[key];
  if (ceiling >= previous.perRunCeilings[key]) return;
  const shown = Math.min(previous.runDefaults.budget[key], previous.perRunCeilings[key], next.pool[key]);
  refuse(shown <= ceiling, [
    ...field(`/values/runDefaults/budget/${key}`, 'above_ceiling'),
    ...field(`/values/perRunCeilings/${key}`, 'above_ceiling'),
  ]);
}

export function requireNewInstallationValues(
  previous: InstallationValues,
  next: InstallationValues,
  smallest: Smallest,
): void {
  capacityKeys.forEach((key) => {
    const pool = next.pool[key];
    if (changed(pool, previous.pool[key]))
      refuse(!smallest || pool >= smallest[key], field(`/values/pool/${key}`, 'below_smallest_run'));
    const ceiling = next.perRunCeilings[key];
    if (changed(ceiling, previous.perRunCeilings[key]))
      refuse(ceiling <= pool, field(`/values/perRunCeilings/${key}`, 'above_pool'));
    const value = next.runDefaults.budget[key];
    if (changed(value, previous.runDefaults.budget[key]))
      budgetValue(`/values/runDefaults/budget/${key}`, value, { pool, ceiling });
    else loweredCeiling(previous, next, key);
  });
}

/** Organisation caps and organisation or workspace run defaults, against the installation's limits. */
export function requireNewOverrides(
  previous: ScopedOverrides,
  next: ScopedOverrides,
  limits: { installation: InstallationValues; smallest: Smallest },
): void {
  const { installation, smallest } = limits;
  capacityKeys.forEach((key) => {
    const pool = installation.pool[key];
    const budget = next.runDefaults?.budget?.[key];
    if (changed(budget, previous.runDefaults?.budget?.[key]))
      budgetValue(`/overrides/runDefaults/budget/${key}`, budget, { pool, ceiling: installation.perRunCeilings[key] });
    const cap = next.capacity?.[key];
    if (!changed(cap, previous.capacity?.[key])) return;
    refuse(cap <= pool, field(`/overrides/capacity/${key}`, 'above_pool'));
    refuse(!smallest || cap >= smallest[key], field(`/overrides/capacity/${key}`, 'below_smallest_run'));
  });
}
