import type { InstallationRecord } from '../../../app/src/domain/settings/index.js';
import { validateInstallation } from '../../../app/src/domain/settings/index.js';
import { BelowPoolError } from '../types.js';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { capture, requireInput } from '../src/capture.js';
import { machineShare, SHARE_STEP } from './share.js';
import type { DaemonTotals } from './share.js';
import { LONG_RUN } from '../starter/long-runs.js';

export interface CapacityChangePlan {
  readonly previousSettings: InstallationRecord;
  readonly request: ProvisionRequest;
}

/** Grow the installed per-run memory limit only. Physical capacity is not inferred. */
export function planMemoryChange(
  request: ProvisionRequest,
  settings: InstallationRecord,
  memoryBytes: number,
  context: ProvisionContext,
): CapacityChangePlan {
  const previous = capture(request, context).request;
  requireInput(
    Number.isSafeInteger(memoryBytes) && memoryBytes > previous.installationValues.perRunCeilings.memoryBytes,
  );
  requireInput(memoryBytes > settings.values.perRunCeilings.memoryBytes);
  requireInput(memoryBytes <= previous.agentPolicy.pool.memoryBytes);
  if (memoryBytes > settings.values.pool.memoryBytes) throw new BelowPoolError();
  const installationValues = structuredClone(settings.values);
  installationValues.perRunCeilings.memoryBytes = memoryBytes;
  installationValues.runDefaults.budget.memoryBytes = memoryBytes;
  const agentPolicy = structuredClone(previous.agentPolicy);
  agentPolicy.perRun.memoryBytes = memoryBytes;
  validateInstallation(installationValues, {
    pool: previous.installationValues.pool,
    perRun: { ...previous.installationValues.perRunCeilings, memoryBytes },
    supportedProfiles: previous.installationValues.supportedProfiles,
  });
  return finishPlan(previous, settings, { ...previous, installationValues, agentPolicy }, context);
}

/** Grow only the aggregate output quota; storage allocation and per-run budgets stay fixed. */
export function planOutputPoolChange(
  request: ProvisionRequest,
  settings: InstallationRecord,
  outputBytes: number,
  context: ProvisionContext,
): CapacityChangePlan {
  const previous = capture(request, context).request;
  requireInput(Number.isSafeInteger(outputBytes) && outputBytes > previous.installationValues.pool.outputBytes);
  requireInput(outputBytes > previous.agentPolicy.pool.outputBytes && outputBytes > settings.values.pool.outputBytes);
  const installationValues = structuredClone(settings.values);
  installationValues.pool.outputBytes = outputBytes;
  const agentPolicy = structuredClone(previous.agentPolicy);
  agentPolicy.pool.outputBytes = outputBytes;
  validateInstallation(installationValues, {
    pool: { ...previous.installationValues.pool, outputBytes },
    perRun: previous.installationValues.perRunCeilings,
    supportedProfiles: previous.installationValues.supportedProfiles,
  });
  return finishPlan(previous, settings, { ...previous, installationValues, agentPolicy }, context);
}

/**
 * Decision 036: grow the CPU and memory share to what the measured Docker daemon can give.
 * The pool, the per-run ceilings and the agent's matching policy all become the share, so
 * an isolated run may use the whole organisation cap. The engine accepts caps down to one
 * sizing step. The share only grows; organisation caps and run defaults stay as set.
 */
export function planShareChange(
  request: ProvisionRequest,
  settings: InstallationRecord,
  daemon: DaemonTotals,
  context: ProvisionContext,
): CapacityChangePlan {
  const previous = capture(request, context).request;
  const share = machineShare(daemon, previous.agentPolicy);
  requireInput(share !== null);
  const pool = previous.agentPolicy.pool;
  requireInput(share.cpuMillis >= pool.cpuMillis && share.memoryBytes >= pool.memoryBytes);
  requireInput(share.cpuMillis > pool.cpuMillis || share.memoryBytes > pool.memoryBytes);
  requireInput(
    share.cpuMillis >= settings.values.pool.cpuMillis && share.memoryBytes >= settings.values.pool.memoryBytes,
  );
  const installationValues = structuredClone(settings.values);
  Object.assign(installationValues.pool, share);
  Object.assign(installationValues.perRunCeilings, share);
  const agentPolicy = structuredClone(previous.agentPolicy);
  Object.assign(agentPolicy.pool, share);
  Object.assign(agentPolicy.perRun, share);
  const engine = structuredClone(previous.engine);
  const minimum = engine.manifest.minimumBudget;
  minimum.cpuMillis = Math.min(minimum.cpuMillis, SHARE_STEP.cpuMillis);
  minimum.memoryBytes = Math.min(minimum.memoryBytes, SHARE_STEP.memoryBytes);
  validateInstallation(installationValues, {
    pool: { ...previous.installationValues.pool, ...share },
    perRun: { ...previous.installationValues.perRunCeilings, ...share },
    supportedProfiles: previous.installationValues.supportedProfiles,
  });
  return finishPlan(previous, settings, { ...previous, installationValues, agentPolicy, engine }, context);
}

const higher = (current: number, wanted: number) => Math.max(current, wanted);

/**
 * Decision 090: raise what a run of this length needs: the server's ceiling and the agent's maximum for its time,
 * and both for its output. Only ever upwards; pools, run defaults and narrower organisation limits stay.
 */
export function planRunTimeChange(
  request: ProvisionRequest,
  settings: InstallationRecord,
  milliseconds: number,
  context: ProvisionContext,
): CapacityChangePlan {
  const previous = capture(request, context).request;
  requireInput(Number.isSafeInteger(milliseconds) && milliseconds <= LONG_RUN.timeoutMs);
  requireInput(milliseconds > previous.agentPolicy.maxTimeoutMs);
  const installationValues = structuredClone(settings.values);
  const ceilings = installationValues.perRunCeilings;
  ceilings.timeoutMs = higher(ceilings.timeoutMs, milliseconds);
  const output = Math.min(LONG_RUN.runOutputBytes, installationValues.pool.outputBytes);
  ceilings.outputBytes = higher(ceilings.outputBytes, output);
  const agentPolicy = structuredClone(previous.agentPolicy);
  agentPolicy.maxTimeoutMs = milliseconds;
  const agentOutput = Math.min(LONG_RUN.runOutputBytes, agentPolicy.pool.outputBytes);
  agentPolicy.perRun.outputBytes = higher(agentPolicy.perRun.outputBytes, agentOutput);
  const perRun = previous.installationValues.perRunCeilings;
  validateInstallation(installationValues, {
    pool: previous.installationValues.pool,
    perRun: {
      ...perRun,
      timeoutMs: higher(perRun.timeoutMs, ceilings.timeoutMs),
      outputBytes: higher(perRun.outputBytes, ceilings.outputBytes),
    },
    supportedProfiles: previous.installationValues.supportedProfiles,
  });
  return finishPlan(previous, settings, { ...previous, installationValues, agentPolicy }, context);
}

function finishPlan(
  previous: ProvisionRequest,
  settings: InstallationRecord,
  request: ProvisionRequest,
  context: ProvisionContext,
): CapacityChangePlan {
  requireInput(
    Number.isSafeInteger(settings.version) && settings.version > 0 && Number.isSafeInteger(settings.version + 1),
  );
  requireInput(Number.isSafeInteger(previous.engine.catalogVersion + 1));
  if (previous.exportEngine) requireInput(Number.isSafeInteger(previous.exportEngine.catalogVersion + 1));
  const next = capture(
    {
      ...request,
      engine: { ...request.engine, catalogVersion: previous.engine.catalogVersion + 1 },
      ...(previous.exportEngine
        ? { exportEngine: { ...previous.exportEngine, catalogVersion: previous.exportEngine.catalogVersion + 1 } }
        : {}),
    },
    context,
  ).request;
  return Object.freeze({ previousSettings: structuredClone(settings), request: next });
}
