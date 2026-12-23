import { randomUUID } from 'node:crypto';
import type { SettingsActor, SettingsChange, SettingsCommand } from '../../../ports/settings.js';
import { audit, SYSTEM } from './access/common.js';
import type { SqlConnection } from './connection.js';
import { Entities } from './entities.js';
import type { Bootstrap } from './protocol.js';
import { cancellableExports, cancellableRuns, exportLimit, fits, runLimits } from './queued-work.js';
import type { QueuedExport, QueuedRun } from './queued-work.js';
import { readRunNote } from './run-annotations.js';
import { RunCancellations } from './run-cancellations.js';
import { RunNotes } from './run-notes.js';
import { RunReads } from './run-reads.js';
import { Settings } from './settings.js';
import { Suites } from './suites.js';

const note = (actor: SettingsActor | undefined) =>
  `Cancelled by Beetle Lab: ${actor?.name ?? 'an administrator'} lowered a limit here below what this run was created with. Start a new run from the suite.`;

/**
 * A queued run keeps the size it was created with, so one a change leaves above its limit could
 * never start. Runs already sent to an agent are never stopped.
 */
function cancelRuns(db: SqlConnection, settings: Settings, fitted: readonly QueuedRun[], text: string): number {
  const reads = new RunReads(db, new Suites(db, new Entities(db), () => settings.administratorName()));
  const cancellations = new RunCancellations(db, reads);
  const notes = new RunNotes(db, reads);
  const limit = runLimits(settings);
  const outgrown = fitted.filter((run) => !fits(run.budget, limit(run.organizationId)));
  for (const run of outgrown) {
    const scope = { kind: 'workspace' as const, organizationId: run.organizationId, workspaceId: run.workspaceId };
    const key = { scope, id: run.runId };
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

/** Queued exports; none of them has been sent to an agent. */
function cancelExports(db: SqlConnection, settings: Settings, fitted: readonly QueuedExport[]): number {
  const limit = exportLimit(settings);
  const outgrown = fitted.filter((job) => !fits(job.budget, limit));
  const cancel = db.prepare(
    `UPDATE export_jobs SET cancellation_requested=1,cancelled_by='user',state='cancelled',reason='cancelled',
     version=version+1 WHERE id=?`,
  );
  for (const job of outgrown) cancel.run(job.id);
  return outgrown.length;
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
      detail: `A lower limit cancelled ${counted(cancelled.runs, 'run')} and ${counted(cancelled.exports, 'export')}`,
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
    const runs = cancellableRuns(this.connection, this);
    const exports = cancellableExports(this.connection, this);
    const change = super.change(command);
    record(this.connection, command, {
      runs: cancelRuns(this.connection, this, runs, note(command.actor)),
      exports: cancelExports(this.connection, this, exports),
    });
    return change;
  }
}
