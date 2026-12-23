import { randomUUID } from 'node:crypto';
import type { SettingsChange, SettingsCommand } from '../../../ports/settings.js';
import type { SqlConnection } from './connection.js';
import { pendingFacts } from './dispatch-candidates.js';
import type { DispatchFact } from './dispatch-candidates.js';
import { Entities } from './entities.js';
import type { Bootstrap } from './protocol.js';
import { readRunNote } from './run-annotations.js';
import { RunCancellations } from './run-cancellations.js';
import { RunNotes } from './run-notes.js';
import { RunReads } from './run-reads.js';
import { Settings } from './settings.js';
import { Suites } from './suites.js';

const NOTE =
  'Cancelled by Beetle Lab: the CPU or memory allowed here was lowered below what this run had reserved. Start a new run from the suite.';

const unsent = (row: DispatchFact) =>
  row.state === 'queued' && row.possible_delivery === 0 && row.cancellation_requested === 0;

/**
 * A queued run keeps the CPU and memory it was created with, so one above its organisation's
 * cap could never start. Runs already sent to an agent are never stopped.
 */
function cancelRuns(db: SqlConnection, settings: Settings): void {
  const reads = new RunReads(db, new Suites(db, new Entities(db), () => settings.administratorName()));
  const cancellations = new RunCancellations(db, reads);
  const notes = new RunNotes(db, reads);
  for (const row of pendingFacts(db).filter(unsent)) {
    const cap = settings.organizationCapacity(row.organization_id);
    if (row.cpu_millis <= cap.cpuMillis && row.memory_bytes <= cap.memoryBytes) continue;
    const scope = { kind: 'workspace' as const, organizationId: row.organization_id, workspaceId: row.workspace_id };
    const key = { scope, id: row.run_id };
    const request = { scope, requestId: randomUUID() };
    cancellations.cancel({ kind: 'cancelRun', id: key.id, request, intentDigest: '' });
    // The note says why; one the owner already wrote is kept.
    if (readRunNote(db, reads.get(key)).noteVersion !== 0) continue;
    notes.set({
      kind: 'setRunNote',
      id: key.id,
      updatedAt: new Date().toISOString(),
      request: { ...request, expectedNoteVersion: 0, note: NOTE },
      intentDigest: '',
    });
  }
}

/** Queued exports are bounded by the installation's pool alone; none has been sent to an agent. */
function cancelExports(db: SqlConnection, settings: Settings): void {
  const { pool } = settings.capacity().installation.values;
  db.prepare(
    `UPDATE export_jobs SET cancellation_requested=1,cancelled_by='user',state='cancelled',reason='cancelled',
     version=version+1 WHERE state='queued' AND cancellation_requested=0 AND possible_delivery=0
     AND (cpu_millis>? OR memory_bytes>?)`,
  ).run(pool.cpuMillis, pool.memoryBytes);
}

/** Lowering a cap ends queued work that could no longer start, in the change's own transaction. */
export class QueueAwareSettings extends Settings {
  constructor(
    private readonly connection: SqlConnection,
    bootstrap: Bootstrap,
  ) {
    super(connection, bootstrap);
  }
  override change(command: SettingsCommand): SettingsChange {
    const change = super.change(command);
    if (command.request.scope.kind === 'workspace') return change;
    cancelRuns(this.connection, this);
    cancelExports(this.connection, this);
    return change;
  }
}
