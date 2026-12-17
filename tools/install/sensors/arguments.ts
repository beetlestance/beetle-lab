import { sensorNames, validThermalLimit } from '@beetle/contracts/installation-generation';
import type { SensorName } from '@beetle/contracts/installation-generation';
import { requireInput } from '../src/capture.js';
import type { SensorPolicyChange } from './index.js';

export const sensorFlags = ['--require-sensors', '--thermal-max-celsius'] as const;

/**
 * `--require-sensors none|idle|thermal|idle,thermal` or `--thermal-max-celsius <1-150>|none`;
 * undefined when the flag is not a sensor flag, so the capacity decoder can take it.
 */
export function sensorChange(flag: unknown, value: unknown): SensorPolicyChange | undefined {
  if (flag !== '--require-sensors' && flag !== '--thermal-max-celsius') return undefined;
  requireInput(typeof value === 'string' && value.length <= 32);
  if (flag === '--thermal-max-celsius') {
    if (value === 'none') return { kind: 'thermal', maximumCelsius: null };
    requireInput(/^[1-9][0-9]{0,2}$/u.test(value) && validThermalLimit(Number(value)));
    return { kind: 'thermal', maximumCelsius: Number(value) };
  }
  if (value === 'none') return { kind: 'required', requiredSensors: [] };
  const names = value.split(',');
  requireInput(names.length === new Set(names).size && names.every((name) => sensorNames.includes(name as SensorName)));
  return { kind: 'required', requiredSensors: names as SensorName[] };
}
