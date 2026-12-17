import type { Reservation } from '../admission/index.js';
import type { Operation } from '../backends/docker/index.js';
import { GuardError } from '../guard/index.js';
import type { Entry } from './entry.js';
import type { InstallationOptions } from './types.js';

interface Context {
  readonly options: InstallationOptions;
  guard(entry: Entry, budget: Operation): void;
  stopGuard(entry: Entry): Promise<void>;
}
function fence(entry: Entry): void {
  if (!entry.watch) return;
  entry.watchClosing ??= entry.watch.close();
  void entry.watchClosing?.catch(() => {
    entry.cleanupFailed = true;
  });
}
function claimed(entry: Entry, current: Reservation): boolean {
  return current.createToken !== null || entry.controller !== undefined;
}
/** True only when an unclaimed launch met the guard's watch cap (decision 063); it waits, unlaunched. */
function register(context: Context, entry: Entry, current: Reservation): boolean {
  if (entry.watch || !entry.plan) return false;
  const recovered = claimed(entry, current);
  try {
    entry.watch = context.options.guard.watch(
      Object.freeze({ key: entry.key, plan: entry.plan, outputBytes: current.budget.outputBytes, recovered }),
    );
  } catch (error) {
    /* Failed registration cannot grant launch; claimed work is stopped below. */
    return !recovered && error instanceof GuardError && error.reason === 'capacity';
  }
  return false;
}
function check(context: Context, entry: Entry, budget: Operation): void {
  try {
    context.guard(entry, budget);
  } catch (error) {
    fence(entry);
    throw error;
  }
}
function isReady(entry: Entry, initial: { ready: boolean }): boolean {
  return initial.ready && entry.watch?.status().ready === true && !entry.cancelled;
}
/**
 * No readiness observation grants launch; the controller still checks durable intent. `capacity`
 * means a new launch found the guard full, which admission's cap normally prevents: it defers.
 */
export async function ensureOutputWatch(
  context: Context,
  entry: Entry,
  current: Reservation,
  budget: Operation,
): Promise<boolean | 'capacity'> {
  const full = register(context, entry, current);
  check(context, entry, budget);
  if (full) return 'capacity';
  const initial = entry.watch ? await entry.watch.initial : { ready: false };
  check(context, entry, budget);
  const ready = isReady(entry, initial);
  if (!ready && claimed(entry, current)) await context.stopGuard(entry);
  return ready;
}
