import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createK6ConfigSchema } from '@beetle/contracts/engine-config/k6';
import type { Run } from '@beetle/contracts/api';
import { configuration } from '../../resources/lifecycle/configuration.js';

/**
 * The lifecycle fixture's one owned request, paced at five per second for up to 400 iterations, so
 * every run is still measuring when its engine is killed after two checkpoint turns (about 10 s).
 */
export async function stoppedConfiguration() {
  const config = await configuration();
  config.loadPlan = {
    version: 1,
    scenarios: [
      {
        id: 'main',
        name: 'Stopped_original',
        executor: 'per-vu-iterations',
        vus: 1,
        iterations: 400,
        maxDuration: '120s',
        startTime: '0s',
        gracefulStop: '0s',
      },
    ],
    slos: [],
  };
  config.selections = [
    { scenarioId: 'main', entries: [{ requestId: 'get', weight: 1, wait: { durationMs: 200, jitterMs: 0 } }] },
  ];
  assert(
    createK6ConfigSchema((value) => createHash('sha256').update(value).digest('hex')).validate(config),
    'Stopped-run fixture must validate before Docker effects',
  );
  return config;
}

/** Nine 8 MiB output reservations (72 MiB) fit the stock 128 MiB agent pool, which is never raised. */
export function stoppedBudget(defaults: Run['budget']): Run['budget'] {
  return { ...defaults, outputBytes: 8388608 };
}
