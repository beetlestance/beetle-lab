import { StorageError } from './protocol.js';
import type { ErrorCode } from './protocol.js';
import { SemanticError } from '../../../domain/namespaces/index.js';
import type { SemanticField } from '../../../domain/namespaces/index.js';
import { checkedSettingsFields } from '../../../domain/settings/index.js';
export function safeCode(error: unknown): ErrorCode {
  if (error instanceof SemanticError) return semanticCode(error);
  if (error instanceof StorageError) return error.code;
  if (typeof error === 'object' && error !== null && 'errcode' in error) {
    if (error.errcode === 5 || error.errcode === 6) return 'owned';
    if (typeof error.errcode === 'number' && (error.errcode & 255) === 19) return 'conflict';
  }
  return 'unavailable';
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
