import { encodeJson } from '@beetle/contracts';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { boundedCopy } from '../input-values.js';
import { AGENT_MESSAGE_BYTES, AGENT_REPLY_BYTES } from './limits.js';
import type { AgentOperation } from './limits.js';

export type { AgentOperation } from './limits.js';
export { AGENT_REPLY_BYTES } from './limits.js';

export const AGENT_COMMANDS: readonly string[] = [
  'list',
  'get',
  'revokedAuthorities',
  'create',
  'pending',
  'enrol',
  'credential',
  'rotateKey',
  'seen',
  'update',
  'revoke',
  'requirement',
  'putRequirement',
  'personalAllowed',
  'putPersonalAllowed',
  'runAgent',
  'runHost',
];

export function agentOperation(input: unknown): input is AgentOperation {
  const descriptor = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'kind') : undefined;
  return !!descriptor && 'value' in descriptor && descriptor.value === 'agents';
}
/** Closed message; the HTTP and link boundaries validate the values, the schema bounds the cells. */
export function captureAgentOperation(input: unknown): AgentOperation {
  const value = boundedCopy(input, AGENT_MESSAGE_BYTES) as AgentOperation & { messageId?: number };
  requireRule(agentOperation(value));
  const { messageId, ...rest } = value;
  if (messageId !== undefined) requireRule(Number.isSafeInteger(messageId) && messageId > 0);
  requireRule(Object.keys(rest).length === 3 && AGENT_COMMANDS.includes(rest.command));
  requireRule(rest.args !== null && typeof rest.args === 'object' && !Array.isArray(rest.args));
  return { kind: 'agents', command: rest.command, args: rest.args };
}
export function captureAgentReply(value: unknown): unknown {
  return JSON.parse(encodeJson(value, AGENT_REPLY_BYTES));
}
