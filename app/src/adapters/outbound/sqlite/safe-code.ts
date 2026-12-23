import { NoAgentFits, NoRecordingRoom } from '../../../domain/settings/index.js';
import type { OutputRoom, RunSize } from '../../../domain/settings/index.js';
import { sqlFailure } from './connection.js';
import { StorageError } from './protocol.js';
import type { ErrorCode } from './protocol.js';
import { SemanticError } from '../../../domain/namespaces/index.js';
import type { SemanticField } from '../../../domain/namespaces/index.js';
import { checkedSettingsFields } from '../../../domain/settings/index.js';
export function safeCode(error: unknown): ErrorCode {
  if (error instanceof SemanticError) return semanticCode(error);
  if (error instanceof StorageError) return error.code;
  const failure = sqlFailure(error);
  return failure === 'busy' ? 'owned' : failure === 'constraint' ? 'conflict' : 'unavailable';
}

/**
 * The code a failed operation replies. A pure JavaScript refusal of one value (a contract capture, an
 * encoder bound) and SQLite's TOOBIG and MISMATCH are about that request, not about the store. Only an
 * explicit `unavailable`, or a driver or system failure (it carries `errcode`, `errno` or `code`:
 * I/O, a full disk, corruption, a lost connection), ends the worker.
 */
export function operationCode(error: unknown): ErrorCode {
  const code = safeCode(error);
  if (code !== 'unavailable' || error instanceof StorageError || !(error instanceof Error)) return code;
  return refusedValue(error) ?? code;
}

/** What the canonical JSON codec throws for a value over its bounds. */
const CODEC_REFUSALS: readonly string[] = ['request_limit', 'invalid_json', 'invalid_limit'];
/** SQLITE_TOOBIG and SQLITE_MISMATCH. */
const VALUE_ERRCODES: readonly unknown[] = [18, 20];
function refusedValue(error: Error): ErrorCode | undefined {
  if ('errcode' in error) return VALUE_ERRCODES.includes(error.errcode) ? 'invalid_input' : undefined;
  if ('code' in error || 'errno' in error) return undefined;
  return CODEC_REFUSALS.includes(error.message) ? 'invalid_input' : 'internal';
}

function semanticCode(error: SemanticError): ErrorCode {
  return error.code === 'invalid_value' && error.detail === 'folder_depth' ? 'folder_depth' : error.code;
}

const settingsOperations: readonly unknown[] = ['settings', 'getSettings'];
/** Only settings reads and patches name settings leaves; every other refusal stays code-only. */
export function settingsFields(operation: unknown, error: unknown): SemanticField[] {
  if (!(error instanceof SemanticError) || error.code !== 'invalid_value') return [];
  const kind =
    operation !== null && typeof operation === 'object'
      ? Object.getOwnPropertyDescriptor(operation, 'kind')
      : undefined;
  return kind && settingsOperations.includes(kind.value) ? checkedSettingsFields(error.fields) : [];
}
/** Only the two numbers of a start no agent can hold cross to the caller. */
export function largestRun(error: unknown): RunSize | undefined {
  return error instanceof NoAgentFits ? { ...error.largest } : undefined;
}
/** Only the two numbers of a start whose recordings have no room cross to the caller. */
export function outputRoom(error: unknown): OutputRoom | undefined {
  return error instanceof NoRecordingRoom ? { ...error.room } : undefined;
}
