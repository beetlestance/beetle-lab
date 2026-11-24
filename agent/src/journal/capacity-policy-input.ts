import { validatePrimitive } from '@beetle/contracts';
import type { AdmissionCommand } from '../admission/index.js';
import { MAX_RESOURCE_VALUE } from '../admission/index.js';

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('invalid_input');
}
const integer = (value: unknown, maximum = Number.MAX_SAFE_INTEGER, minimum = 0) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
const exact = (value: object, keys: string[]) =>
  Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));

/** Closed live pool request: a UUID, the expected policy version and positive CPU/memory only. */
export function capacityPolicyInput(input: Extract<AdmissionCommand, { kind: 'capacityPolicy' }>): void {
  requireValid(exact(input, input.request === undefined ? ['kind', 'now'] : ['kind', 'now', 'request']));
  requireValid(integer(input.now, 8_640_000_000_000_000));
  const request = input.request;
  if (request === undefined) return;
  requireValid(request && typeof request === 'object' && exact(request, ['requestId', 'expectedVersion', 'pool']));
  requireValid(typeof request.requestId === 'string' && validatePrimitive('uuid', request.requestId).ok);
  requireValid(request.requestId === request.requestId.toLowerCase() && integer(request.expectedVersion));
  const pool = request.pool;
  requireValid(pool && typeof pool === 'object' && exact(pool, ['cpuMillis', 'memoryBytes']));
  requireValid(integer(pool.cpuMillis, MAX_RESOURCE_VALUE, 1) && integer(pool.memoryBytes, MAX_RESOURCE_VALUE, 1));
}
