import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { modes, overhead } from './aggregate.js';
import type { Limits } from './engine.js';
import { bareTrial } from './bare.js';
import type { ProductContext } from './product.js';
import { budgetLimits, productTrial } from './product.js';
import type { TrialRecord } from './trial.js';
import { sameLimits } from './trial.js';
/** Lets the stack finish settlement work before the next trial starts, in both modes. */
const settleMs = 2000;

/**
 * Runs all fourteen trials in the fixed order. The first product trial fixes the limits;
 * every later trial of either mode must run under exactly those limits.
 */
export async function measure(
  context: ProductContext,
  script: Buffer,
  checkpoint: (trials: readonly TrialRecord[]) => void,
) {
  const records: TrialRecord[] = [];
  let limits: Limits | undefined;
  for (const [index, mode] of modes.entries()) {
    if (index > 0) await delay(settleMs);
    if (mode === 'product') {
      const trial = await productTrial(context, index);
      limits ??= budgetLimits(trial.budget);
      sameLimits(trial.details.limits, limits);
      records.push(trial);
    } else {
      assert(limits, 'Bare trial before any product trial');
      records.push(await bareTrial(context, { index, script, limits }));
    }
    checkpoint(records);
  }
  return { records, limits: limits!, overhead: overhead(records.map((record) => record.measure)) };
}
