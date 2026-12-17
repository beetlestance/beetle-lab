import { validatePrimitive } from '../index.js';

export const sensorNames = ['idle', 'thermal'] as const;
export type SensorName = (typeof sensorNames)[number];
/** Selector version that may carry `sensors`; earlier selectors never do. */
export const SENSOR_POLICY_SELECTOR_VERSION = 3;
/** The source label the agent's thermal policy carries when the selector set it. */
export const SENSOR_POLICY_SOURCE = 'setup-sensor-policy';

/**
 * The selector's `sensors` field (Resources plan R4): the sensors admission requires and the
 * thermal limit, set offline by `setup capacity`. Absent means the provision request's policy.
 * `requiredSensors` is sorted and unique; `thermal` is null when no limit is set.
 */
export interface SensorPolicySelector {
  readonly version: 1;
  readonly operationId: string;
  readonly requiredSensors: readonly SensorName[];
  readonly thermal: { readonly maximumCelsius: number; readonly configuredAt: number } | null;
}
function valid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Installation configuration requires recovery');
}
function record(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  valid(value !== null && typeof value === 'object' && !Array.isArray(value));
  valid(Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
}
/** A thermal limit in whole degrees Celsius, inside the capacity wire's range. */
export function validThermalLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 150;
}
export function captureSensorPolicy(value: unknown): SensorPolicySelector {
  record(value, ['version', 'operationId', 'requiredSensors', 'thermal']);
  valid(value.version === 1 && validatePrimitive('uuid', value.operationId).ok);
  const required = value.requiredSensors;
  valid(Array.isArray(required) && required.length <= sensorNames.length);
  valid(required.every((name, index) => name === sensorNames.filter((sensor) => required.includes(sensor))[index]));
  if (value.thermal !== null) {
    record(value.thermal, ['maximumCelsius', 'configuredAt']);
    const { maximumCelsius, configuredAt } = value.thermal;
    valid(validThermalLimit(maximumCelsius));
    valid(typeof configuredAt === 'number' && Number.isSafeInteger(configuredAt) && configuredAt >= 0);
  }
  return JSON.parse(JSON.stringify(value)) as SensorPolicySelector;
}
/**
 * The selector's sensor policy, or undefined when it carries none. Only selector version 3
 * may carry one; anything malformed is refused, never ignored.
 */
export function recordedSensorPolicy(receipt: unknown): SensorPolicySelector | undefined {
  if (receipt === null || typeof receipt !== 'object' || !Object.hasOwn(receipt, 'sensors')) return undefined;
  const value = receipt as Record<string, unknown>;
  valid(value.version === SENSOR_POLICY_SELECTOR_VERSION);
  return captureSensorPolicy(value.sensors);
}
/** The agent configuration with the recorded policy in place of the request's. */
export function withSensorPolicy<T extends object>(configuration: T, policy: SensorPolicySelector): T {
  const { thermal: _previous, ...rest } = configuration as T & { thermal?: unknown };
  void _previous;
  return {
    ...rest,
    requiredSensors: [...policy.requiredSensors],
    ...(policy.thermal
      ? {
          thermal: {
            maximumCelsius: policy.thermal.maximumCelsius,
            source: SENSOR_POLICY_SOURCE,
            configuredAt: policy.thermal.configuredAt,
          },
        }
      : {}),
  } as T;
}
