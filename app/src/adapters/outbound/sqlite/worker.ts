import { withActing } from './access/attribution.js';
import { captureHistoricalIdentity } from './historical-native.js';
import { validateHistoricalMode } from './historical.js';
import { parentPort, workerData } from 'node:worker_threads';
import { checkedBootstrap, checkedOperation } from './input.js';
import { captureReply } from './reply-capture.js';
import { initialize, initializeHistorical, registerConnection } from './schema.js';
import { openPostgresMetadata } from '../postgres/worker.js';
import type { PostgresMetadataLocation } from '../postgres/worker.js';
import type { SqlConnection } from './connection.js';
import { Store, largestRun, outputRoom, safeCode, settingsFields } from './store.js';
import { operationCode } from './safe-code.js';
import { RunRefused, StorageError } from './protocol.js';
import type { Bootstrap, Command, Reply } from './protocol.js';

const port = parentPort;
if (!port) throw new Error('Storage worker required');
function commandId(message: unknown): unknown {
  const descriptor =
    message !== null && typeof message === 'object' ? Object.getOwnPropertyDescriptor(message, 'messageId') : undefined;
  const messageId: unknown = descriptor && 'value' in descriptor ? descriptor.value : undefined;
  return messageId;
}
/** The only trace of an `internal` refusal: fixed names, never a value or a message. */
function reportRefusal(message: unknown, error: unknown): void {
  const kind = message !== null && typeof message === 'object' && 'kind' in message ? String(message.kind) : 'unknown';
  const name = error instanceof Error ? error.name : 'unknown';
  process.stderr.write(`${JSON.stringify({ component: 'metadata', event: 'operation_refused', kind, name })}\n`);
}
interface WorkerData {
  path: string;
  bootstrap: Bootstrap;
  readOnly?: true;
  historicalIdentity?: string;
  /** Plan P5: the metadata lives in Postgres; `path` is then unused. */
  postgres?: PostgresMetadataLocation;
}
/** SQLite by default; Postgres when the composition root chose it from the store binding. */
function openConnection(data: WorkerData, progress: () => void): SqlConnection {
  if (!data.postgres)
    return data.readOnly ? initializeHistorical(data.path, data.historicalIdentity) : initialize(data.path, progress);
  if (data.readOnly) throw new StorageError('invalid_input');
  const db = openPostgresMetadata(data.postgres, progress);
  registerConnection(db);
  return db;
}
/** A refusal with what its operation may name: settings leaves, or the two numbers of a refused start. */
function refusal(failure: Extract<Reply, { ok: false }>, message: unknown, error: unknown): Reply {
  const largest = largestRun(error);
  if (largest) return { ...failure, largest };
  const room = outputRoom(error);
  if (room) return { ...failure, room };
  if (error instanceof RunRefused && error.problems.length)
    return { ...failure, problems: [...error.problems].slice(0, 32) };
  const fields = settingsFields(message, error);
  return fields.length > 0 ? { ...failure, fields } : failure;
}

function start(): void {
  let store: Store;
  let runtimeTtlMs: number;
  try {
    const data = workerData as WorkerData;
    validateHistoricalMode(data.readOnly, data.bootstrap.runtime);
    captureHistoricalIdentity(data.readOnly, data.historicalIdentity);
    const bootstrap = checkedBootstrap(data.bootstrap);
    runtimeTtlMs = bootstrap.runtimeTtlMs ?? 5000;
    // Progress after the open and after each committed migration step renews the parent's
    // startup deadline, so a slow but progressing disk is not mistaken for a stall.
    const progress = () => port?.postMessage({ kind: 'progress' } satisfies Reply);
    const db = openConnection(data, progress);
    try {
      store = new Store(db, bootstrap);
    } catch (error) {
      db.close();
      throw error;
    }
  } catch (error) {
    port?.postMessage({ kind: 'startup_error', code: safeCode(error) } satisfies Reply);
    port?.close();
    return;
  }
  port?.on('message', (message: unknown) => {
    const messageId = commandId(message);
    if (typeof messageId !== 'number' || !Number.isSafeInteger(messageId) || messageId <= 0) {
      port.postMessage({ kind: 'startup_error', code: 'unavailable' } satisfies Reply);
      return;
    }
    try {
      const { acting, ...command } = message as Command & { acting?: unknown };
      const operation = checkedOperation(command as Command, runtimeTtlMs);
      const original = withActing(acting, () => store.execute(operation));
      const value = captureReply(operation, original);
      port.postMessage({ kind: 'result', messageId, ok: true, value } satisfies Reply);
      if (operation.kind === 'close') port.close();
    } catch (error) {
      const code = operationCode(error);
      if (code === 'internal') reportRefusal(message, error);
      port.postMessage(refusal({ kind: 'result', messageId, ok: false, code }, message, error));
    }
  });
  port?.postMessage({ kind: 'ready' } satisfies Reply);
}
start();
