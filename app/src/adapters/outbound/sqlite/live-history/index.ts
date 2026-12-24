import { captureLiveMetricHistory, captureLiveMetricSnapshot, liveMetricScopeMatches } from '@beetle/contracts/api';
import type { LiveMetricArchivePrefix, LiveMetricHistory, LiveMetricSnapshot } from '@beetle/contracts/api';
import { jsonNodeCount } from '@beetle/contracts';
import { captureEventBinding } from '../../../../domain/events/index.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import type { LiveHistoryStore } from '../../../../ports/live-history.js';
import type { SqlConnection, SqlRow } from '../connection.js';
import { boundedCopy, sha256, uuid } from '../input-values.js';
import { transaction } from '../transaction.js';
import {
  LIVE_HISTORY_ATTEMPTS,
  LIVE_HISTORY_FRAME_MESSAGE_BYTES,
  LIVE_HISTORY_MAX_BYTES,
  LIVE_HISTORY_MAX_NODES,
  LIVE_HISTORY_MAX_WINDOWS,
  LIVE_HISTORY_MIN_STRIDE_MS,
} from './limits.js';
import type { LiveAttemptList, LiveHistoryOperation, LiveHistoryValue } from './operations.js';

export { LIVE_HISTORY_FRAME_MESSAGE_BYTES, LIVE_HISTORY_LIST_BYTES } from './limits.js';
export type { LiveHistoryOperation } from './operations.js';

const kinds = ['listLiveAttempts', 'recordLiveFrame', 'readLiveHistory', 'sweepLiveHistory'];
export function liveHistoryOperation(input: unknown): input is LiveHistoryOperation {
  if (!input || typeof input !== 'object') return false;
  const descriptor = Object.getOwnPropertyDescriptor(input, 'kind');
  return !!descriptor && 'value' in descriptor && kinds.includes(descriptor.value as string);
}
const hasKeys = (value: object, keys: readonly string[]) =>
  Object.keys(value)
    .filter((key) => key !== 'messageId')
    .sort()
    .join(',') === [...keys].sort().join(',');
/** Closed shapes only; the worker transport may add a positive safe-integer messageId. */
export function captureLiveHistoryOperation(input: unknown): LiveHistoryOperation {
  const copy = boundedCopy(input, LIVE_HISTORY_FRAME_MESSAGE_BYTES) as LiveHistoryOperation;
  requireRule(liveHistoryOperation(copy));
  if (copy.kind === 'listLiveAttempts' || copy.kind === 'sweepLiveHistory') requireRule(hasKeys(copy, ['kind']));
  else if (copy.kind === 'readLiveHistory') {
    requireRule(hasKeys(copy, ['kind', 'attemptId']));
    uuid(copy.attemptId);
  } else {
    requireRule(hasKeys(copy, ['kind', 'attemptId', 'nowMs', 'frame']));
    uuid(copy.attemptId);
    requireRule(Number.isSafeInteger(copy.nowMs) && copy.nowMs >= 0 && typeof copy.frame === 'string');
  }
  return copy;
}

const iso = (ms: number) => new Date(ms).toISOString();
const natural = (value: unknown): number => {
  const number = Number(value);
  requireRule(Number.isSafeInteger(number) && number >= 0);
  return number;
};
/** The metric half of an archive prefix; the target half is not kept (decision 076). */
function metricPrefix(prefix: LiveMetricArchivePrefix): LiveMetricArchivePrefix {
  const { scope, windows, endTimeMs, data, index } = prefix;
  return { scope, windows, endTimeMs, data, index };
}

/**
 * Decision 076: the interim history of a run that is still going, kept from the live frames the engine
 * pushes. One header and at most `LIVE_HISTORY_MAX_WINDOWS` windows per attempt, thinned by a stride that
 * doubles whenever a row, byte or node bound is passed. Both rows follow their attempt (`ON DELETE CASCADE`).
 */
export class LiveHistories {
  constructor(private readonly db: SqlConnection) {}
  execute(input: LiveHistoryOperation): LiveHistoryValue {
    const operation = captureLiveHistoryOperation(input);
    return transaction(this.db, () => {
      switch (operation.kind) {
        case 'listLiveAttempts':
          return this.attempts();
        case 'recordLiveFrame':
          return this.record(operation.attemptId, operation.nowMs, operation.frame);
        case 'readLiveHistory':
          return readInterimHistory(this.db, operation.attemptId);
        case 'sweepLiveHistory':
          return this.sweep();
      }
    });
  }
  /** Attempts of runs that are still going and whose execution the agent acknowledged. */
  private attempts(): LiveAttemptList {
    const rows = this.db
      .prepare(
        `SELECT r.id run_id,t.organization_id,t.workspace_id,t.id attempt_id,t.intent_digest,e.journal_authority
         FROM runs r JOIN attempts t ON t.id=r.active_attempt_id JOIN execution_records e ON e.attempt_id=t.id
         WHERE r.state='active' AND e.acknowledged_generation=1 AND t.generation=1 AND e.journal_authority IS NOT NULL
         ORDER BY r.id LIMIT ${LIVE_HISTORY_ATTEMPTS}`,
      )
      .all();
    return {
      attempts: rows.map((row) =>
        captureEventBinding({
          key: {
            runId: row.run_id,
            attempt: {
              organizationId: row.organization_id,
              workspaceId: row.workspace_id,
              attemptId: row.attempt_id,
              intentDigest: row.intent_digest,
              generation: 1,
            },
          },
          journalAuthority: row.journal_authority,
        }),
      ),
    };
  }
  private record(attemptId: string, nowMs: number, text: string): number {
    const frame = captureLiveMetricSnapshot(JSON.parse(text), sha256);
    if (!this.owns(attemptId, frame)) return 0;
    const head = this.header(attemptId, frame, nowMs);
    this.keepPrefix(attemptId, frame, head.prefix);
    if (!this.due(attemptId, frame, head.strideMs)) return 0;
    const stored = storedWindow(frame);
    this.db
      .prepare(
        `INSERT OR IGNORE INTO execution_live_windows(attempt_id,sequence,start_ms,end_ms,series_json,bytes,nodes)
         VALUES(?,?,?,?,?,?,?)`,
      )
      .run(
        attemptId,
        frame.sourceSequence,
        frame.startTimeMs,
        frame.endTimeMs,
        stored.json,
        stored.bytes,
        stored.nodes,
      );
    this.compact(attemptId, head.strideMs);
    return 1;
  }
  /** Whether this frame's window gets a row; either way the newest totals move to where they belong. */
  private due(attemptId: string, frame: LiveMetricSnapshot, strideMs: number): boolean {
    const last = this.db
      .prepare('SELECT max(end_ms) last FROM execution_live_windows WHERE attempt_id=?')
      .get(attemptId);
    const lastEnd = last?.last === null || last?.last === undefined ? -1 : natural(last.last);
    if (frame.endTimeMs <= lastEnd) return false;
    const thinned = lastEnd >= 0 && frame.endTimeMs - lastEnd < strideMs;
    // A thinned window's totals are still the newest; a kept window takes them over.
    if (frame.endpoints && lastEnd >= 0)
      keepTotals(this.db, attemptId, lastEnd, thinned ? frame.endpoints.total : undefined);
    return !thinned;
  }
  /** The attempt belongs to a run that is going, in the scope the frame names. */
  private owns(attemptId: string, frame: LiveMetricSnapshot): boolean {
    const owner = this.db
      .prepare(
        `SELECT t.organization_id,t.workspace_id FROM attempts t JOIN runs r ON r.active_attempt_id=t.id
         WHERE t.id=? AND r.state='active'`,
      )
      .get(attemptId);
    return (
      !!owner &&
      liveMetricScopeMatches(frame.scope, { ...frame.scope, attemptId }) &&
      frame.scope.organizationId.toLowerCase() === owner.organization_id &&
      frame.scope.workspaceId.toLowerCase() === owner.workspace_id
    );
  }
  /** The header of this producer's history; another epoch or subset starts the history over. */
  private header(attemptId: string, frame: LiveMetricSnapshot, nowMs: number) {
    let row = this.db.prepare('SELECT * FROM execution_live_history WHERE attempt_id=?').get(attemptId);
    if (row && (row.producer_epoch !== frame.producerEpoch || row.subset_digest !== frame.subsetDigest)) {
      this.db.prepare('DELETE FROM execution_live_history WHERE attempt_id=?').run(attemptId);
      row = undefined;
    }
    if (!row) {
      this.db
        .prepare(
          `INSERT INTO execution_live_history(attempt_id,producer_epoch,subset_digest,scope_json,subset_json,prefix_json,
           stride_ms,updated_at) VALUES(?,?,?,?,?,NULL,0,?)`,
        )
        .run(
          attemptId,
          frame.producerEpoch,
          frame.subsetDigest,
          JSON.stringify(frame.scope),
          JSON.stringify(frame.subset),
          iso(nowMs),
        );
      return { strideMs: 0, prefix: null as LiveMetricArchivePrefix | null };
    }
    this.db.prepare('UPDATE execution_live_history SET updated_at=? WHERE attempt_id=?').run(iso(nowMs), attemptId);
    const prefix =
      typeof row.prefix_json === 'string' ? (JSON.parse(row.prefix_json) as LiveMetricArchivePrefix) : null;
    return { strideMs: natural(row.stride_ms), prefix };
  }
  private keepPrefix(attemptId: string, frame: LiveMetricSnapshot, kept: LiveMetricArchivePrefix | null): void {
    const prefix = frame.archivePrefix;
    if (!prefix || (kept && prefix.windows < kept.windows)) return;
    this.db
      .prepare('UPDATE execution_live_history SET prefix_json=? WHERE attempt_id=?')
      .run(JSON.stringify(metricPrefix(prefix)), attemptId);
  }
  /** Over a bound, double the stride and drop the rows closer together than it; the newest row stays. */
  private compact(attemptId: string, startStrideMs: number): void {
    let stride = startStrideMs;
    for (let round = 0; round < 16; round++) {
      const rows = this.db
        .prepare('SELECT sequence,end_ms,bytes,nodes FROM execution_live_windows WHERE attempt_id=? ORDER BY sequence')
        .all(attemptId);
      const total = (column: string) => rows.reduce((sum, row) => sum + Number(row[column]), 0);
      if (
        rows.length <= LIVE_HISTORY_MAX_WINDOWS &&
        total('bytes') <= LIVE_HISTORY_MAX_BYTES &&
        total('nodes') <= LIVE_HISTORY_MAX_NODES
      )
        break;
      stride = Math.max(LIVE_HISTORY_MIN_STRIDE_MS, stride * 2);
      let kept = -Infinity;
      rows.forEach((row, index) => {
        const end = Number(row.end_ms);
        if (index === 0 || index === rows.length - 1 || end - kept >= stride) kept = end;
        else
          this.db
            .prepare('DELETE FROM execution_live_windows WHERE attempt_id=? AND sequence=?')
            .run(attemptId, Number(row.sequence));
      });
    }
    if (stride !== startStrideMs)
      this.db.prepare('UPDATE execution_live_history SET stride_ms=? WHERE attempt_id=?').run(stride, attemptId);
  }
  /**
   * The recorded chart replaces the interim one: gone once the attempt's files are finalised and no chart
   * job is left that could still fail. A stopped run without usable files keeps it as its chart, and so does a run
   * with a damaged file, whose recorded chart may be the one that is missing.
   */
  private sweep(): number {
    return Number(
      this.db
        .prepare(
          `DELETE FROM execution_live_history WHERE
           EXISTS(SELECT 1 FROM execution_output_finalizations f WHERE f.attempt_id=execution_live_history.attempt_id)
           AND (NOT EXISTS(SELECT 1 FROM execution_stopped_chart_jobs j WHERE j.attempt_id=execution_live_history.attempt_id)
            OR EXISTS(SELECT 1 FROM execution_stopped_chart_jobs j WHERE j.attempt_id=execution_live_history.attempt_id
             AND j.state='done'))
           AND NOT EXISTS(SELECT 1 FROM execution_output_slots s WHERE s.attempt_id=execution_live_history.attempt_id
             AND json_extract(s.slot_json,'$.p')='damaged')`,
        )
        .run().changes,
    );
  }
}

/**
 * A window is stored as its series, or with an endpoint part as `{series, endpoints, totals}`: every
 * endpoint's figures for the window, and on the newest row the figures over all windows so far.
 */
interface StoredWindow {
  series: LiveMetricSnapshot['series'];
  endpoints?: string;
  totals?: string;
}
function storedWindow({ series, endpoints }: LiveMetricSnapshot) {
  const value = endpoints ? { series, endpoints: endpoints.window, totals: endpoints.total } : series;
  // The newest row's totals are outside the bounds: one row carries them, and the reply's margin covers it.
  const bounded = endpoints ? { series, endpoints: endpoints.window } : series;
  return {
    json: JSON.stringify(value),
    bytes: Buffer.byteLength(JSON.stringify(bounded)),
    nodes: jsonNodeCount(bounded),
  };
}
function readWindow(text: unknown): StoredWindow {
  const value = JSON.parse(text as string) as StoredWindow | StoredWindow['series'];
  return Array.isArray(value) ? { series: value } : value;
}
/** Moves or drops the totals of the row ending at `endMs`. */
function keepTotals(db: SqlConnection, attemptId: string, endMs: number, totals: string | undefined): void {
  const row = db
    .prepare('SELECT series_json FROM execution_live_windows WHERE attempt_id=? AND end_ms=?')
    .get(attemptId, endMs);
  if (!row) return;
  const { series, endpoints } = readWindow(row.series_json);
  const value = {
    series,
    ...(endpoints === undefined ? {} : { endpoints }),
    ...(totals === undefined ? {} : { totals }),
  };
  db.prepare('UPDATE execution_live_windows SET series_json=? WHERE attempt_id=? AND end_ms=?').run(
    JSON.stringify(value),
    attemptId,
    endMs,
  );
}

function sample(row: SqlRow) {
  const { series, endpoints } = readWindow(row.series_json);
  return {
    sequence: natural(row.sequence),
    startTimeMs: natural(row.start_ms),
    endTimeMs: natural(row.end_ms),
    series,
    ...(endpoints === undefined ? {} : { endpoints }),
  };
}
/** The interim history as the API serves it, or null when there is none worth showing. */
export function readInterimHistory(db: SqlConnection, attemptId: string): LiveMetricHistory | null {
  const head = db.prepare('SELECT * FROM execution_live_history WHERE attempt_id=?').get(attemptId);
  if (!head || typeof head.prefix_json !== 'string') return null;
  const prefix = JSON.parse(head.prefix_json) as LiveMetricArchivePrefix;
  const rows = db.prepare('SELECT * FROM execution_live_windows WHERE attempt_id=? ORDER BY sequence').all(attemptId);
  // The newest row holds the totals, also when the prefix does not reach it yet.
  const totals = rows.length ? readWindow(rows.at(-1)!.series_json).totals : undefined;
  const samples = rows
    .map(sample)
    .filter((window) => window.sequence <= prefix.windows && window.endTimeMs <= prefix.endTimeMs);
  if (!samples.length) return null;
  try {
    return captureLiveMetricHistory(
      {
        prefix,
        scope: JSON.parse(head.scope_json as string),
        producerEpoch: head.producer_epoch,
        subset: JSON.parse(head.subset_json as string),
        subsetDigest: head.subset_digest,
        sampled: samples.length < prefix.windows,
        samples,
        ...(totals === undefined ? {} : { endpointTotals: totals }),
      },
      sha256,
    );
  } catch {
    return null;
  }
}

/** The backend-side view of the interim history; `call` is the metadata worker transport. */
export function liveHistoryClient(call: (operation: LiveHistoryOperation) => Promise<unknown>): LiveHistoryStore {
  return {
    attempts: async () => ((await call({ kind: 'listLiveAttempts' })) as LiveAttemptList).attempts,
    record: async (attemptId, frame, nowMs) => {
      await call({ kind: 'recordLiveFrame', attemptId, nowMs, frame: JSON.stringify(frame) });
    },
    read: (attemptId) => call({ kind: 'readLiveHistory', attemptId }) as Promise<LiveMetricHistory | null>,
    sweep: () => call({ kind: 'sweepLiveHistory' }) as Promise<number>,
  };
}
