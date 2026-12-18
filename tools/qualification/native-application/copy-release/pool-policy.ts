/**
 * Decision 069: the installed policy and suite of the `copy-release` release case. Only output
 * changes from the starter policy: the agent's output pool equals one run's output budget, so an
 * earlier run's unreleased copy always leaves too little room for the next run.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createK6ConfigSchema } from '@beetle/contracts/engine-config/k6';
import type { SuiteConfig } from '../../../../engines/k6/compiler/suite/index.js';
import { starterPolicy } from '../../../install/starter/policy.js';
import type { DaemonTotals } from '../../../install/capacity/share.js';

/** One run's output budget, as repeated-memory asks for (enough for the k6 output carve-up). */
export const RUN_OUTPUT_BYTES = 8 * 1048576;
/** The agent's whole output pool: one run's budget, nothing more. */
export const POOL_OUTPUT_BYTES = RUN_OUTPUT_BYTES;
/** Runs in sequence; run 3 can start only once copies 1 and 2 are released. */
export const POOL_RUNS = 3;
/** Requests one run sends to the synthetic target (1 VU x 20 iterations). */
export const RUN_REQUESTS = 20;

export function poolPolicy(daemon: DaemonTotals) {
  const policy = starterPolicy(daemon);
  const output = { outputBytes: RUN_OUTPUT_BYTES };
  const values = policy.installationValues;
  const manifest = policy.engine.manifest;
  return {
    ...policy,
    installationValues: {
      ...values,
      pool: { ...values.pool, outputBytes: POOL_OUTPUT_BYTES },
      perRunCeilings: { ...values.perRunCeilings, ...output },
      runDefaults: { ...values.runDefaults, budget: { ...values.runDefaults.budget, ...output } },
    },
    agentPolicy: {
      ...policy.agentPolicy,
      pool: { ...policy.agentPolicy.pool, outputBytes: POOL_OUTPUT_BYTES },
      perRun: { ...policy.agentPolicy.perRun, ...output },
    },
    engine: {
      ...policy.engine,
      manifest: {
        ...manifest,
        defaultBudget: { ...manifest.defaultBudget, ...output },
        // As the starter writes it: the execute phase may use the whole run budget.
        phases: manifest.phases.map((phase) => (phase.phase === 'execute' ? { ...phase, ...output } : phase)),
      },
    },
  };
}

/** A short run against the fixture's synthetic target (`/ready` once, then `/work`). */
export function poolConfiguration(): SuiteConfig {
  const config: SuiteConfig = {
    version: 1,
    target: 'http://target:8080',
    secrets: [],
    datasets: [],
    requests: [
      {
        id: 'get',
        name: 'Copy release work',
        method: 'GET',
        path: '/work',
        query: {},
        headers: {},
        assertions: [{ id: 'ok', kind: 'statusEq', value: 200, required: true }],
      },
    ],
    readiness: {
      path: '/ready',
      attempts: 1,
      intervalMs: 0,
      timeoutMs: 1000,
      wallBudgetMs: 1000,
      expectedStatus: 200,
      assertions: [],
    },
    loadPlan: {
      version: 1,
      scenarios: [
        {
          id: 'main',
          name: 'Copy_release_pool',
          executor: 'per-vu-iterations',
          vus: 1,
          iterations: RUN_REQUESTS,
          maxDuration: '30s',
          startTime: '0s',
          gracefulStop: '0s',
        },
      ],
      slos: [],
    },
    selections: [
      { scenarioId: 'main', entries: [{ requestId: 'get', weight: 1, wait: { durationMs: 100, jitterMs: 0 } }] },
    ],
  };
  assert(createK6ConfigSchema((value) => createHash('sha256').update(value).digest('hex')).validate(config));
  return config;
}
