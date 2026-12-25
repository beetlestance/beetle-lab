import { executionArtifacts } from '@beetle/contracts';
import type { SqlConnection, SqlOutputValue } from '../connection.js';
import { captureRunArtifactCursor, encodeRunArtifactCursor } from '@beetle/contracts/api';
import type { RunStoppedHistory, Run, RunArtifactPage } from '@beetle/contracts/api';
import type { RunAttemptReadKey } from '../../../../ports/run-artifacts.js';
import type { RunKey } from '../../../../ports/runs.js';
import type { PublishedArtifactRead } from '../../../../ports/run-artifacts.js';
import type { EventBinding } from '../../../../ports/events.js';
import { captureEventBinding } from '../../../../domain/events/index.js';
import { readSourceStoppedHistory } from '../output-finalization/stopped-history.js';
import { readRetainedStoppedHistory } from '../output-absence/stopped-history.js';
import { readEnvelope, loadOutput } from '../output-custody/index.js';
import { settledArtifact } from '../output-custody/slot.js';
import { OutputAbsences } from '../output-absence/index.js';
import { readInterimHistory } from '../live-history/index.js';
import { transaction } from '../transaction.js';
import { StorageError } from '../protocol.js';
import { snapshotSource } from './snapshot.js';
import { captureArtifactReadOperation, captureArtifactReadReply } from './wire.js';
import type { ArtifactReadOperation } from './wire.js';
export { artifactReadOperation, captureArtifactReadOperation, captureArtifactReadReply } from './wire.js';
export type { ArtifactReadOperation } from './wire.js';
type Row = Record<string, SqlOutputValue>;
function requireEvidence(condition: unknown): asserts condition {
  if (!condition) throw new StorageError('unavailable');
}
/** The chart worker's state for the attempt: waiting or running, rebuilt, or failed with one reason. */
function chartState(job: Row): unknown {
  if (job.state === 'queued' || job.state === 'running') return { state: 'pending' };
  if (job.state === 'failed') return { state: 'failed', reason: job.reason };
  requireEvidence(typeof job.history_json === 'string');
  return { state: 'ready', history: JSON.parse(job.history_json) as unknown };
}
/**
 * The chart of a stopped run: the worker's while it waits or once it succeeded; otherwise the interim history kept
 * while the run went (decision 076), then the worker's failure.
 */
function stoppedChart(db: SqlConnection, attemptId: string, job: Row | undefined): unknown {
  if (job && job.state !== 'failed') return chartState(job);
  const interim = readInterimHistory(db, attemptId);
  if (interim) return { state: 'ready', history: interim };
  return job ? chartState(job) : undefined;
}
function matches(row: Row, binding: EventBinding): void {
  const a = binding.key.attempt;
  requireEvidence(
    row.attempt_id === a.attemptId &&
      row.run_id === binding.key.runId &&
      row.organization_id === a.organizationId &&
      row.workspace_id === a.workspaceId &&
      row.intent_digest === a.intentDigest &&
      row.generation === 1 &&
      row.journal_authority === binding.journalAuthority,
  );
}
/** Read-only publication evidence. Uses bounded shared source/slot readers, never a writer or native file probe. */
export class RunArtifacts {
  constructor(
    private readonly db: SqlConnection,
    private readonly runs: { get(key: RunKey): Run },
  ) {}
  execute(input: ArtifactReadOperation): RunArtifactPage | PublishedArtifactRead | RunStoppedHistory {
    const operation = captureArtifactReadOperation(input);
    return transaction(this.db, () => {
      const value =
        operation.kind === 'getRunStoppedHistory' ? this.stoppedHistory(operation.key) : this.read(operation);
      return captureArtifactReadReply(operation, value);
    });
  }
  private read(operation: Exclude<ArtifactReadOperation, { kind: 'getRunStoppedHistory' }>): unknown {
    const key = operation.kind === 'listRunArtifacts' ? operation.query : operation.key;
    this.requireAvailable(key);
    const run = this.runs.get(key);
    const binding = this.binding(run, key.attemptId);
    const page: RunArtifactPage = {
      id: run.id,
      scope: run.scope,
      attemptId: key.attemptId,
      generation: 1,
      availability: 'pending',
      manifestDigest: null,
      items: [],
      nextCursor: null,
    };
    const final = this.db.prepare('SELECT * FROM execution_output_finalizations WHERE attempt_id=?').get(key.attemptId);
    const absent = this.db
      .prepare('SELECT * FROM execution_output_absence_finalizations WHERE attempt_id=?')
      .get(key.attemptId);
    requireEvidence(!(final && absent));
    if (!binding) {
      requireEvidence(!final && !absent);
      return this.unready(operation, page);
    }
    const source = readEnvelope(this.db, binding);
    if (absent) {
      matches(absent, binding);
      requireEvidence(source === null);
      const proof = new OutputAbsences(this.db).read(binding);
      requireEvidence(
        proof &&
          'proofDigest' in proof &&
          proof.proofDigest === absent.proof_digest &&
          proof.closure.finalAgentSeq === absent.final_agent_seq,
      );
      return this.unready(operation, { ...page, availability: 'absent' });
    }
    if (!final) {
      this.pendingSource(operation, binding, source);
      return this.unready(operation, page);
    }
    return this.published(operation, page, binding, final, source);
  }
  private stoppedHistory(key: RunAttemptReadKey): unknown {
    this.requireAvailable(key);
    const run = this.runs.get(key);
    if (run.activeAttemptId !== key.attemptId || !['cancelled', 'errored'].includes(run.state))
      throw new StorageError('not_found');
    const binding = this.binding(run, key.attemptId);
    if (!binding) throw new StorageError('not_found');
    const sourceReceipt = this.db
      .prepare('SELECT * FROM execution_output_finalizations WHERE attempt_id=?')
      .get(key.attemptId);
    const absenceReceipt = this.db
      .prepare('SELECT * FROM execution_output_absence_finalizations WHERE attempt_id=?')
      .get(key.attemptId);
    requireEvidence(!(sourceReceipt && absenceReceipt));
    const job = this.db
      .prepare('SELECT state,reason,history_json FROM execution_stopped_chart_jobs WHERE attempt_id=?')
      .get(key.attemptId);
    const chart = stoppedChart(this.db, key.attemptId, job);
    if (chart) return chart;
    // A history an earlier release stored with the finalisation.
    const observation = sourceReceipt
      ? this.sourceStoppedHistory(binding, sourceReceipt)
      : absenceReceipt
        ? this.absenceStoppedHistory(binding, absenceReceipt)
        : null;
    if (!observation) throw new StorageError('not_found');
    return { state: 'ready', history: JSON.parse(observation.json) as unknown };
  }
  private sourceStoppedHistory(binding: EventBinding, receipt: Row) {
    matches(receipt, binding);
    const source = readEnvelope(this.db, binding);
    requireEvidence(
      source &&
        source.sourceDigest === receipt.source_digest &&
        source.manifest.manifestDigest === receipt.manifest_digest &&
        source.closure.finalAgentSeq === receipt.final_agent_seq,
    );
    return readSourceStoppedHistory(this.db, binding, source.sourceDigest);
  }
  private absenceStoppedHistory(binding: EventBinding, receipt: Row) {
    matches(receipt, binding);
    const proof = new OutputAbsences(this.db).read(binding);
    requireEvidence(
      proof && proof.proofDigest === receipt.proof_digest && proof.closure.finalAgentSeq === receipt.final_agent_seq,
    );
    return readRetainedStoppedHistory(this.db, proof);
  }
  private requireAvailable(key: RunKey): void {
    if (
      this.db
        .prepare('SELECT 1 FROM output_deletion_intents WHERE run_id=? AND organization_id=? AND workspace_id=?')
        .get(key.id, key.scope.organizationId, key.scope.workspaceId)
    )
      throw new StorageError('not_found');
  }
  private pendingSource(
    operation: Exclude<ArtifactReadOperation, { kind: 'getRunStoppedHistory' }>,
    binding: EventBinding,
    source: ReturnType<typeof readEnvelope>,
  ): void {
    if (!source) return;
    // Validate bounded persisted slot structure even before publication is complete.
    requireEvidence(loadOutput(this.db, binding).kind === 'adopted');
    if (
      operation.kind === 'getRunArtifact' &&
      !executionArtifacts(source.manifest.result).some((a) => a.artifactId === operation.key.artifactId)
    ) {
      throw new StorageError('not_found');
    }
  }
  private published(
    operation: Exclude<ArtifactReadOperation, { kind: 'getRunStoppedHistory' }>,
    page: RunArtifactPage,
    binding: EventBinding,
    final: Row,
    source: ReturnType<typeof readEnvelope>,
  ): unknown {
    matches(final, binding);
    requireEvidence(
      source &&
        final.source_digest === source.sourceDigest &&
        final.manifest_digest === source.manifest.manifestDigest &&
        final.final_agent_seq === source.closure.finalAgentSeq,
    );
    const state = loadOutput(this.db, binding);
    requireEvidence(state.kind === 'adopted' && state.artifacts.every(settledArtifact));
    // A file whose every copy was damaged is named, never served.
    const lost = new Set(state.artifacts.filter((a) => a.phase === 'damaged').map((a) => a.artifactId));
    if (operation.kind === 'getRunArtifact') {
      const artifact = state.artifacts.find((a) => a.artifactId === operation.key.artifactId);
      if (!artifact || lost.has(artifact.artifactId)) throw new StorageError('not_found');
      const descriptor = executionArtifacts(source.manifest.result).find(
        (item) => item.artifactId === artifact.artifactId,
      );
      requireEvidence(descriptor);
      const snapshot = snapshotSource(this.db, binding.key.runId, descriptor.kind);
      return { record: { binding, artifact }, kind: descriptor.kind, ...(snapshot ? { snapshot } : {}) };
    }
    const declared = executionArtifacts(source.manifest.result);
    const damaged = declared.filter((item) => lost.has(item.artifactId));
    const ready = { ...page, availability: 'ready' as const, manifestDigest: source.manifest.manifestDigest };
    return this.page(
      operation,
      damaged.length ? { ...ready, damaged } : ready,
      declared.filter((item) => !lost.has(item.artifactId)),
    );
  }
  private unready(
    operation: Exclude<ArtifactReadOperation, { kind: 'getRunStoppedHistory' }>,
    page: RunArtifactPage,
  ): RunArtifactPage {
    if (operation.kind === 'getRunArtifact')
      throw new StorageError(page.availability === 'pending' ? 'conflict' : 'not_found');
    if (operation.query.cursor !== undefined) throw new StorageError('invalid_input');
    return page;
  }
  private page(
    operation: Extract<ArtifactReadOperation, { kind: 'listRunArtifacts' }>,
    page: RunArtifactPage,
    artifacts: Readonly<RunArtifactPage['items']>,
  ): RunArtifactPage {
    const query = operation.query;
    const start = query.cursor === undefined ? null : captureRunArtifactCursor(query.cursor);
    const ordinal = start?.ordinal ?? 0;
    if (start) checkPosition(start, page, artifacts.length);
    if (query.kinds) {
      const items = artifacts.filter((item) => query.kinds!.includes(item.kind)).slice(0, query.limit);
      return { ...page, items, nextCursor: null };
    }
    const items = artifacts.slice(ordinal, ordinal + query.limit);
    const next = ordinal + items.length;
    return {
      ...page,
      items,
      nextCursor:
        next < artifacts.length
          ? encodeRunArtifactCursor({
              lane: 'artifacts',
              organizationId: page.scope.organizationId,
              workspaceId: page.scope.workspaceId,
              runId: page.id,
              attemptId: page.attemptId,
              generation: 1,
              manifestDigest: page.manifestDigest!,
              ordinal: next,
            })
          : null,
    };
  }
  private binding(run: Run, attemptId: string): EventBinding | null {
    const row = this.db
      .prepare(
        `SELECT t.intent_digest,t.generation,e.acknowledged_generation,e.journal_authority,
      e.run_id,e.organization_id,e.workspace_id,e.intent_digest retained_digest,
      EXISTS(SELECT 1 FROM execution_output_sources s WHERE s.attempt_id=t.id) has_source
      FROM attempts t LEFT JOIN execution_records e ON e.attempt_id=t.id
      WHERE t.id=? AND t.run_id=? AND t.organization_id=? AND t.workspace_id=?`,
      )
      .get(attemptId, run.id, run.scope.organizationId, run.scope.workspaceId);
    if (!row) throw new StorageError('not_found');
    requireEvidence(
      row.run_id === null ||
        (row.run_id === run.id &&
          row.organization_id === run.scope.organizationId &&
          row.workspace_id === run.scope.workspaceId &&
          row.retained_digest === row.intent_digest),
    );
    if (row.acknowledged_generation === null) {
      requireEvidence(row.has_source === 0 && row.generation === null);
      return null;
    }
    requireEvidence(row.acknowledged_generation === 1 && row.generation === 1);
    return captureEventBinding({
      key: {
        runId: run.id,
        attempt: {
          organizationId: run.scope.organizationId,
          workspaceId: run.scope.workspaceId,
          attemptId,
          intentDigest: row.intent_digest,
          generation: 1,
        },
      },
      journalAuthority: row.journal_authority,
    });
  }
}

function checkPosition(
  start: ReturnType<typeof captureRunArtifactCursor>,
  page: RunArtifactPage,
  length: number,
): void {
  if (
    start.runId !== page.id ||
    start.attemptId !== page.attemptId ||
    start.organizationId !== page.scope.organizationId ||
    start.workspaceId !== page.scope.workspaceId ||
    start.manifestDigest !== page.manifestDigest ||
    start.ordinal >= length
  ) {
    throw new StorageError('invalid_input');
  }
}
