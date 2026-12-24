import { encodeJson } from '@beetle/contracts';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { boundedCopy } from '../input-values.js';
import { ENVIRONMENT_MESSAGE_BYTES, ENVIRONMENT_REPLY_BYTES } from './limits.js';
import type { EnvironmentOperation } from './limits.js';

export const ENVIRONMENT_COMMANDS: readonly string[] = [
  ...['list', 'get', 'create', 'update', 'archive'],
  ...['listWorkspace', 'putWorkspace', 'getLocal', 'putLocal'],
  ...['listSecrets', 'setSecret', 'deleteSecret', 'sealedSecrets', 'useSecretKey', 'countSecrets'],
];

export function environmentOperation(input: unknown): input is EnvironmentOperation {
  const descriptor = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'kind') : undefined;
  return !!descriptor && 'value' in descriptor && descriptor.value === 'environments';
}
export function captureEnvironmentOperation(input: unknown): EnvironmentOperation {
  const value = boundedCopy(input, ENVIRONMENT_MESSAGE_BYTES) as EnvironmentOperation & { messageId?: number };
  requireRule(environmentOperation(value));
  const { messageId, ...rest } = value;
  if (messageId !== undefined) requireRule(Number.isSafeInteger(messageId) && messageId > 0);
  requireRule(Object.keys(rest).length === 3 && ENVIRONMENT_COMMANDS.includes(rest.command));
  requireRule(rest.args !== null && typeof rest.args === 'object' && !Array.isArray(rest.args));
  return { kind: 'environments', command: rest.command, args: rest.args };
}
export function captureEnvironmentReply(value: unknown): unknown {
  return JSON.parse(encodeJson(value, ENVIRONMENT_REPLY_BYTES));
}
