import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { validatePrimitive } from '@beetle/contracts';
import { INSTALLATION_RECEIPT_BYTES, sensorNames, validThermalLimit } from '@beetle/contracts/installation-generation';
import type { SensorName, SensorPolicySelector } from '@beetle/contracts/installation-generation';
import { ProvisionError } from '../types.js';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { canonical, capture } from '../src/capture.js';
import type { Captured } from '../src/capture.js';
import { configurationStatePath } from '../src/configuration.js';
import { PrivateFiles } from '../src/files.js';
import { parse, readReceipt, SELECTOR_VERSION } from '../src/receipt.js';
import type { Receipt } from '../src/receipt.js';
import { acquireLeases } from '../upgrade/quiescence.js';

/** One part of the sensor policy, set to an absolute value; the other part is kept. */
export type SensorPolicyChange =
  | { readonly kind: 'required'; readonly requiredSensors: readonly SensorName[] }
  | { readonly kind: 'thermal'; readonly maximumCelsius: number | null };
export interface SensorPolicyInput {
  /** The installed request (`installedRequest`), whose agent policy is the baseline. */
  readonly request: ProvisionRequest;
  readonly change: SensorPolicyChange;
  readonly operationId: string;
  /** Wall clock for the thermal limit's `configuredAt`; tests pass a fixed one. */
  readonly now?: () => number;
}
export interface SensorPolicyResult {
  readonly installationId: string;
  readonly operationId: string;
  readonly status: 'changed' | 'unchanged';
  readonly requiredSensors: readonly SensorName[];
  readonly maximumCelsius: number | null;
}
interface Policy {
  readonly requiredSensors: readonly SensorName[];
  readonly maximumCelsius: number | null;
}
let active = false;

function validChange(change: SensorPolicyChange): boolean {
  if (change.kind === 'thermal') return change.maximumCelsius === null || validThermalLimit(change.maximumCelsius);
  const names = change.requiredSensors;
  return (
    change.kind === 'required' &&
    Array.isArray(names) &&
    names.length === new Set(names).size &&
    names.every((name) => sensorNames.includes(name))
  );
}
const sorted = (names: readonly SensorName[]) => sensorNames.filter((name) => names.includes(name));
function baseline(request: ProvisionRequest): Policy {
  const policy = request.agentPolicy;
  return { requiredSensors: sorted(policy.requiredSensors), maximumCelsius: policy.thermal?.maximumCelsius ?? null };
}
function effective(request: ProvisionRequest, receipt: Receipt): Policy {
  const sensors = receipt.sensors;
  if (!sensors) return baseline(request);
  return { requiredSensors: sensors.requiredSensors, maximumCelsius: sensors.thermal?.maximumCelsius ?? null };
}
function target(current: Policy, change: SensorPolicyChange): Policy {
  return change.kind === 'required'
    ? { ...current, requiredSensors: sorted(change.requiredSensors) }
    : { ...current, maximumCelsius: change.maximumCelsius };
}
/** Reads the selector raw first so an unfinished capacity change or upgrade is named, not reported as damage. */
async function installed(c: Captured): Promise<Receipt> {
  const files = new PrivateFiles(c);
  try {
    await files.pin(c.request.root);
    await files.pin(join(c.request.root, 'config'));
    const selector = parse(await files.read(configurationStatePath(c.request.root), INSTALLATION_RECEIPT_BYTES));
    if ((selector as { phase?: unknown } | null)?.phase !== 'ready') throw new ProvisionError('conflict');
    const receipt = await readReceipt(c, files);
    // A pending offline upgrade owns the selector until it is activated or rolled back.
    if (receipt.upgradeFence !== undefined) throw new ProvisionError('upgrade_blocked');
    // The field needs a version 3 selector; the upgrade's state step writes one.
    if (receipt.version !== SELECTOR_VERSION) throw new ProvisionError('upgrade_required');
    return receipt;
  } finally {
    await files.close();
  }
}
/** One atomic selector rename, refused if the selector moved since it was read under the leases. */
async function publish(c: Captured, expected: Receipt, sensors: SensorPolicySelector | undefined, operationId: string) {
  const files = new PrivateFiles(c);
  try {
    await files.pin(c.request.root);
    await files.pin(join(c.request.root, 'config'));
    const current = await readReceipt(c, files);
    if (canonical(current) !== canonical(expected)) throw new ProvisionError('conflict');
    const { sensors: _previous, ...rest } = current;
    void _previous;
    const value: Receipt = sensors ? { ...rest, sensors } : rest;
    await files.ready(value, `${operationId}-sensors`, configurationStatePath(c.request.root), true);
  } finally {
    await files.close();
  }
}
/** The selector field for a policy: absent when it equals the request's, so the request applies. */
function selectorField(input: SensorPolicyInput, receipt: Receipt, policy: Policy): SensorPolicySelector | undefined {
  if (canonical(policy) === canonical(baseline(input.request))) return undefined;
  const kept = receipt.sensors?.thermal;
  const configuredAt =
    kept && kept.maximumCelsius === policy.maximumCelsius ? kept.configuredAt : (input.now ?? Date.now)();
  return {
    version: 1,
    operationId: input.operationId,
    requiredSensors: [...policy.requiredSensors],
    thermal: policy.maximumCelsius === null ? null : { maximumCelsius: policy.maximumCelsius, configuredAt },
  };
}
async function apply(c: Captured, input: SensorPolicyInput, receipt: Receipt): Promise<SensorPolicyResult> {
  const policy = target(effective(input.request, receipt), input.change);
  const result = (status: SensorPolicyResult['status']) =>
    Object.freeze({ installationId: receipt.installationId, operationId: input.operationId, status, ...policy });
  if (canonical(policy) === canonical(effective(input.request, receipt))) return result('unchanged');
  await publish(c, receipt, selectorField(input, receipt, policy), input.operationId);
  return result('changed');
}

/**
 * Offline sensor policy change (Resources plan R4). Services stopped, both startup leases held,
 * no unfinished upgrade or capacity change. Only the selector's `sensors` field changes; the
 * agent reads it at its next start, so its policy digest changes. Setting the policy already
 * in force is `unchanged` and writes nothing, so a replay after a crash is safe.
 */
export async function changeSensorPolicy(
  input: SensorPolicyInput,
  context: ProvisionContext,
): Promise<SensorPolicyResult> {
  if (!validatePrimitive('uuid', input.operationId).ok || !validChange(input.change))
    throw new ProvisionError('invalid_input');
  if (active) throw new ProvisionError('conflict');
  active = true;
  try {
    const c = capture(input.request, { ...context, deadline: Math.min(context.deadline, performance.now() + 30_000) });
    const receipt = await installed(c);
    const leases = acquireLeases(c, receipt);
    try {
      return await apply(c, input, receipt);
    } finally {
      leases.close();
    }
  } finally {
    active = false;
  }
}
