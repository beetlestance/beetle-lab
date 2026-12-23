import { randomUUID } from 'node:crypto';
import type { SettingsActor, SettingsChange, SettingsCommand } from '../../../ports/settings.js';
import { audit, SYSTEM } from './access/common.js';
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

const note = (actor: SettingsActor | undefined) =>
  `Cancelled by Beetle Lab: ${actor?.name ?? 'an administrator'} lowered the CPU or memory allowed here below what this run had reserved. Start a new run from the suite.`;

const unsent = (row: DispatchFact) =>
  row.state === 'queued' && row.possible_delivery === 0 && row.cancellation_requested === 0;

type Cap = { cpuMillis: number; memoryBytes: number };
const fits = (row: { cpu_millis: number; memory_bytes: number }, cap: Cap) =>
  row.cpu_millis <= cap.cpuMillis && row.memory_bytes <= cap.memoryBytes;

/** The queued runs that fit their organisation's cap now: the only ones a change can cancel. */
function runnable(db: SqlConnection, settings: Settings): DispatchFact[] {
  return pendingFacts(db)
    .filter(unsent)
    .filter((row) => fits(row, settings.organizationCapacity(row.organization_id)));
}

/**
 * A queued run keeps the CPU and memory it was created with, so one a change leaves above its
 * organisation's cap could never start. Runs already sent to an agent are never stopped.
 */
function cancelRuns(db: SqlConnection, settings: Settings, fitted: readonly DispatchFact[], text: string): number {
  const reads = new RunReads(db, new Suites(db, new Entities(db), () => settings.administratorName()));
  const cancellations = new RunCancellations(db, reads);
  const notes = new RunNotes(db, reads);
  const outgrown = fitted.filter((row) => !fits(row, settings.organizationCapacity(row.organization_id)));
  for (const row of outgrown) {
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
      request: { ...request, expectedNoteVersion: 0, note: text },
      intentDigest: '',
    });
  }
  return outgrown.length;
}

/** Queued exports are bounded by the installation's pool alone; none has been sent to an agent. */
function cancelExports(db: SqlConnection, settings: Settings, before: Cap): number {
  const { pool } = settings.capacity().installation.values;
  const result = db
    .prepare(
      `UPDATE export_jobs SET cancellation_requested=1,cancelled_by='user',state='cancelled',reason='cancelled',
       version=version+1 WHERE state='queued' AND cancellation_requested=0 AND possible_delivery=0
       AND cpu_millis<=? AND memory_bytes<=? AND (cpu_millis>? OR memory_bytes>?)`,
    )
    .run(before.cpuMillis, before.memoryBytes, pool.cpuMillis, pool.memoryBytes);
  return Number(result.changes);
}

const counted = (count: number, noun: string) => `${count} queued ${noun}${count === 1 ? '' : 's'}`;

/** Its own audit row, in the change's transaction: who lowered the limit and how much it cancelled. */
function record(db: SqlConnection, command: SettingsCommand, cancelled: { runs: number; exports: number }): void {
  if (cancelled.runs + cancelled.exports === 0) return;
  const { scope } = command.request;
  audit(
    db,
    command.actor ?? SYSTEM,
    {
      action: 'cancelOutgrownWork',
      targetKind: scope.kind,
      targetId: scope.kind === 'organization' ? scope.organizationId.toLowerCase() : null,
      workspaceId: null,
      detail: `Lower CPU or memory cancelled ${counted(cancelled.runs, 'run')} and ${counted(cancelled.exports, 'export')}`,
    },
    new Date().toISOString(),
  );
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
    if (command.request.scope.kind === 'workspace') return super.change(command);
    const fitted = runnable(this.connection, this);
    const before = { ...this.capacity().installation.values.pool };
    const change = super.change(command);
    record(this.connection, command, {
      runs: cancelRuns(this.connection, this, fitted, note(command.actor)),
      exports: cancelExports(this.connection, this, before),
    });
    return change;
  }
}
