import { requireRule } from '../../../domain/namespaces/index.js';
import type { ErrorCode } from './protocol.js';
import type { SemanticField } from '../../../domain/namespaces/index.js';
import type { RunProblem } from '../../../domain/environments/index.js';
import type { OutputRoom, RunSize } from '../../../domain/settings/index.js';
import { checkedSettingsFields } from '../../../domain/settings/index.js';
import { STORAGE_ERROR_CODES } from './protocol.js';

export type WorkerReply =
  | { kind: 'progress' }
  | { kind: 'ready' }
  | { kind: 'startup_error'; code: ErrorCode }
  | { kind: 'result'; messageId: number; ok: true; value: unknown }
  | {
      kind: 'result';
      messageId: number;
      ok: false;
      code: ErrorCode;
      fields?: SemanticField[];
      largest?: RunSize;
      room?: OutputRoom;
      problems?: RunProblem[];
    };

function fields(input: object, names: readonly string[]): void {
  const keys = Reflect.ownKeys(input);
  requireRule(keys.length === names.length && names.every((name) => keys.includes(name)));
}
function data(input: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(input, name);
  requireRule(descriptor !== undefined && 'value' in descriptor);
  return descriptor.value as unknown;
}
function errorCode(input: unknown): ErrorCode {
  requireRule(typeof input === 'string' && STORAGE_ERROR_CODES.includes(input as ErrorCode));
  return input as ErrorCode;
}
function startupReply(input: object, kind: unknown): Exclude<WorkerReply, { kind: 'result' }> {
  if (kind === 'ready' || kind === 'progress') {
    fields(input, ['kind']);
    return { kind };
  }
  requireRule(kind === 'startup_error');
  fields(input, ['kind', 'code']);
  return { kind: 'startup_error', code: errorCode(data(input, 'code')) };
}
/** A start no agent can hold: `invalid_value` and the largest agent's two numbers. */
function refusedSize(input: object, messageId: number): WorkerReply {
  fields(input, ['kind', 'messageId', 'ok', 'code', 'largest']);
  requireRule(data(input, 'code') === 'invalid_value');
  const { cpuMillis, memoryBytes } = data(input, 'largest') as RunSize;
  requireRule(Number.isSafeInteger(cpuMillis) && Number.isSafeInteger(memoryBytes));
  return { kind: 'result', messageId, ok: false, code: 'invalid_value', largest: { cpuMillis, memoryBytes } };
}
/** A start whose recordings have no room: `invalid_value` and the two output limits. */
function refusedRoom(input: object, messageId: number): WorkerReply {
  fields(input, ['kind', 'messageId', 'ok', 'code', 'room']);
  requireRule(data(input, 'code') === 'invalid_value');
  const { neededBytes, allowedBytes } = data(input, 'room') as OutputRoom;
  requireRule(Number.isSafeInteger(neededBytes) && Number.isSafeInteger(allowedBytes));
  return { kind: 'result', messageId, ok: false, code: 'invalid_value', room: { neededBytes, allowedBytes } };
}
/** A run that cannot start in an environment: `environment_problems` and the fields that say why. */
function refusedProblems(input: object, messageId: number): WorkerReply {
  fields(input, ['kind', 'messageId', 'ok', 'code', 'problems']);
  requireRule(data(input, 'code') === 'environment_problems');
  const problems = data(input, 'problems') as RunProblem[];
  requireRule(Array.isArray(problems) && problems.length > 0 && problems.length <= 32);
  return { kind: 'result', messageId, ok: false, code: 'environment_problems', problems };
}
function refusedNumbers(input: object, messageId: number): WorkerReply | undefined {
  if (Object.hasOwn(input, 'largest')) return refusedSize(input, messageId);
  if (Object.hasOwn(input, 'problems')) return refusedProblems(input, messageId);
  return Object.hasOwn(input, 'room') ? refusedRoom(input, messageId) : undefined;
}
/** Capture only fixed control fields. The selected operation owns payload bounds;
 * walking an Offer carrier here would incorrectly reapply original-root limits.
 */
export function captureWorkerReply(input: unknown): WorkerReply {
  requireRule(input !== null && typeof input === 'object');
  requireRule([Object.prototype, null].includes(Object.getPrototypeOf(input) as object | null));
  const kind = data(input, 'kind');
  if (kind !== 'result') return startupReply(input, kind);
  const messageId = data(input, 'messageId');
  const ok = data(input, 'ok');
  requireRule(typeof messageId === 'number' && Number.isSafeInteger(messageId) && messageId > 0);
  requireRule(typeof ok === 'boolean');
  if (ok) {
    fields(input, ['kind', 'messageId', 'ok', 'value']);
    return { kind, messageId, ok, value: data(input, 'value') };
  }
  const sized = refusedNumbers(input, messageId);
  if (sized) return sized;
  const named = Object.hasOwn(input, 'fields');
  fields(input, named ? ['kind', 'messageId', 'ok', 'code', 'fields'] : ['kind', 'messageId', 'ok', 'code']);
  const code = errorCode(data(input, 'code'));
  if (!named) return { kind, messageId, ok, code };
  const settings = checkedSettingsFields(data(input, 'fields'));
  requireRule(code === 'invalid_value' && settings.length > 0);
  return { kind, messageId, ok, code, fields: settings };
}
