import type { SqlConnection } from './connection.js';
import { executeEnvironments, captureEnvironmentOperation, captureEnvironmentReply } from './environments/index.js';
import type { EnvironmentOperation } from './environments/index.js';
import type { InputReads } from './input-reads.js';
import type { Inputs } from './inputs.js';
import { StorageError } from './protocol.js';
import type { Operation, Value } from './protocol.js';
import { readRunConfig } from './run-config.js';
import { previewRun } from './run-preview.js';
import type { RunReads } from './run-reads.js';
import type { Settings } from './settings.js';
import type { Suites } from './suites.js';
import { transaction } from './transaction.js';

/** Operation families the Store hands on whole. */
export function environmentStoreOperation(
  db: SqlConnection,
  settings: Settings,
  operation: EnvironmentOperation,
): Value {
  const captured = captureEnvironmentOperation(operation);
  return captureEnvironmentReply(executeEnvironments(db, captured, () => settings.administratorName())) as Value;
}
/** The two reads of a run's resolved configuration; anything else is refused. */
export function environmentRunRead(
  db: SqlConnection,
  stores: { suites: Suites; settings: Settings; reads: RunReads },
  operation: Operation,
): Value {
  const { suites, settings, reads } = stores;
  // One read transaction, so the answer is of one moment.
  if (operation.kind === 'previewRun')
    return transaction(db, () => previewRun(db, suites, settings, operation.request));
  if (operation.kind === 'getRunConfig') return transaction(db, () => readRunConfig(db, reads, operation.key));
  throw new StorageError('invalid_input');
}
export function inputOperation(
  db: SqlConnection,
  inputs: Inputs,
  reads: InputReads,
  operation: Operation,
  mutation: () => Value,
): Value {
  switch (operation.kind) {
    case 'input':
      return mutation();
    case 'advanceInput':
      return transaction(db, () => inputs.advance(operation.command));
    case 'getInput':
      return inputs.get(operation.key);
    case 'listInputs':
    case 'recoverInputs':
      return reads.list(operation.query);
    case 'inputStorage':
      return inputs.storage();
    case 'listInputUsage':
      return reads.usage(operation.query);
    case 'recordInputShape':
      return transaction(db, () => inputs.recordShape(operation.shape));
    default:
      throw new StorageError('invalid_input');
  }
}
