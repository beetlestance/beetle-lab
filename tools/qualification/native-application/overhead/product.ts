import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ApiClient } from '@beetle/contracts/api';
import { finished, value } from '../public-api.js';
import type { saveRevision } from '../public-api.js';
import { labelled, stopped } from './engine.js';
import type { Limits } from './engine.js';
import type { TrialContext } from './trial.js';
import { abandon, begin, finish } from './trial.js';
type Budget = NonNullable<Parameters<ApiClient['createRun']>[0]['body']['budget']>;
export interface ProductContext extends TrialContext {
  readonly api: ApiClient;
  readonly installationId: string;
  readonly saved: Awaited<ReturnType<typeof saveRevision>>;
  readonly budget: Budget;
}

/** The one engine container that appeared under this installation after the run was created. */
async function discover(context: ProductContext, known: ReadonlySet<string>): Promise<string> {
  const deadline = performance.now() + 30000;
  while (performance.now() < deadline) {
    const fresh = (await labelled(context.transport, `dev.beetle.installation=${context.installationId}`)).filter(
      (id) => !known.has(id),
    );
    assert(fresh.length <= 1, 'More than one new engine container');
    if (fresh[0]) return fresh[0];
    await delay(100);
  }
  throw Error('Product engine container did not appear');
}

/** Docker applies the run's stored budget (decision 036); the bare trials copy these limits. */
export function budgetLimits(budget: { cpuMillis: number; memoryBytes: number; pids: number }): Limits {
  return {
    nanoCpus: budget.cpuMillis * 1_000_000,
    memoryBytes: budget.memoryBytes,
    memorySwapBytes: budget.memoryBytes,
    pids: budget.pids,
  };
}

/** One run through the public API, exactly as a user starts it. */
export async function productTrial(context: ProductContext, index: number) {
  const known = new Set(await labelled(context.transport, `dev.beetle.installation=${context.installationId}`));
  const opened = begin(context);
  try {
    const queued = value(
      await context.api.createRun({
        params: context.saved.params,
        body: {
          scope: context.saved.scope,
          requestId: randomUUID(),
          revisionId: context.saved.revision.id,
          engineProfile: 'k6-local',
          budget: context.budget,
          executionPolicy: { mode: 'parallel', preferIdle: false },
        },
      }),
    );
    const id = await discover(context, known);
    opened.sampler.add(id);
    const engine = await stopped(context.transport, id, 90000);
    const settled = await finished(context.api, queued, 200);
    assert.equal(engine.attempt, settled.run.activeAttemptId, 'Engine container belongs to another attempt');
    assert.deepEqual(engine.limits, budgetLimits(settled.run.budget), 'Engine limits differ from the run budget');
    const record = await finish(context, opened, { index, mode: 'product', engine });
    return { ...record, budget: settled.run.budget };
  } catch (error) {
    await abandon(opened.sampler);
    throw error;
  }
}
