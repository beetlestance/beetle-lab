import { EVENT_MAX_RETAINED_ROWS } from '../../../domain/events/index.js';
import { closedEventsReady, finalEventsReady } from './output-finalization/facts.js';
import { migration042 } from './migration042.js';
import { stoppedHistoryProjection } from './migration041.js';

/**
 * Decision 055. A blocked event log used to keep its Run `finalizing` for ever. An immutable
 * closure now records the blocked reason, the stored prefix and the final agent sequence (from
 * the adopted source or absence proof), and authorises a discard ACK through that sequence.
 * Both closure views are rebuilt from their latest projections with the closure-aware predicate;
 * a cursor that never blocks reads exactly as before. Frozen: never derive this from later views.
 */
const end = 's.final_agent_seq';
function closable(projection: string): string {
  const parts = projection.split(`${finalEventsReady(end)} events_ready`);
  if (parts.length !== 2) throw new Error('Unexpected event readiness projection');
  return parts.join(`${closedEventsReady(end)} events_ready`);
}
function between(sql: string, start: string, stop: string): string {
  const [, after] = sql.split(start);
  const [body] = after?.split(stop) ?? [];
  if (!body) throw new Error('Unexpected migration 042 shape');
  return body;
}
const finalization = between(
  migration042,
  'DROP VIEW output_finalization_evidence;',
  'CREATE TRIGGER source_stopped_history_insert',
);
const reasons = "('cursor_expired','quota_exhausted','missing_receipt','replay_conflict')";
const finalized = `EXISTS(SELECT 1 FROM execution_output_finalizations WHERE attempt_id=OLD.attempt_id)
  OR EXISTS(SELECT 1 FROM execution_output_absence_finalizations WHERE attempt_id=OLD.attempt_id)`;
const known = (table: string) =>
  `EXISTS(SELECT 1 FROM ${table} s WHERE s.attempt_id=c.attempt_id AND s.final_agent_seq=NEW.closed_through)`;
const immutable = ['INSERT', 'UPDATE']
  .map(
    (event) => `CREATE TRIGGER settlement_event_closures_${event.toLowerCase()} BEFORE ${event} ON event_closures
 WHEN backend_settlement_active()=1 BEGIN SELECT RAISE(ABORT,'settlement original immutable');END;`,
  )
  .join('\n');

export const migration049 = `
CREATE TABLE event_closures (
 attempt_id TEXT PRIMARY KEY,generation INTEGER NOT NULL CHECK(generation=1),
 reason TEXT NOT NULL CHECK(reason IN ${reasons}),
 durable_through INTEGER NOT NULL CHECK(typeof(durable_through)='integer'
  AND durable_through BETWEEN 0 AND ${EVENT_MAX_RETAINED_ROWS}),
 closed_through INTEGER NOT NULL CHECK(typeof(closed_through)='integer'
  AND closed_through BETWEEN durable_through AND 9007199254740991),
 ack_confirmed_through INTEGER NOT NULL DEFAULT 0 CHECK(typeof(ack_confirmed_through)='integer'
  AND ack_confirmed_through IN (0,closed_through) AND (reason!='missing_receipt' OR ack_confirmed_through=0)),
 FOREIGN KEY(attempt_id,generation) REFERENCES event_cursors(attempt_id,generation)
) WITHOUT ROWID;
CREATE TRIGGER event_closure_insert BEFORE INSERT ON event_closures BEGIN
 SELECT CASE WHEN NEW.ack_confirmed_through!=0 OR NOT EXISTS(SELECT 1 FROM event_cursors c
  JOIN execution_records e ON e.attempt_id=c.attempt_id AND e.acknowledged_generation=c.generation
  WHERE c.attempt_id=NEW.attempt_id AND c.generation=NEW.generation AND c.blocked_reason=NEW.reason
   AND c.durable_through=NEW.durable_through AND c.event_count=NEW.durable_through AND e.event_pending=1
   AND (${known('execution_output_sources')} OR ${known('execution_output_absences')}))
 THEN RAISE(ABORT,'event closure requires a blocked log and its final sequence') END; END;
CREATE TRIGGER event_closure_update BEFORE UPDATE ON event_closures
 WHEN NEW.attempt_id IS NOT OLD.attempt_id OR NEW.generation IS NOT OLD.generation OR NEW.reason IS NOT OLD.reason
  OR NEW.durable_through IS NOT OLD.durable_through OR NEW.closed_through IS NOT OLD.closed_through
  OR NEW.ack_confirmed_through<OLD.ack_confirmed_through OR ${finalized}
 BEGIN SELECT RAISE(ABORT,'immutable event closure'); END;
CREATE TRIGGER event_closure_retained BEFORE DELETE ON event_closures
 WHEN backend_settlement_delete('event_closures',OLD.attempt_id) IS NOT 1
 BEGIN SELECT RAISE(ABORT,'retained event closure'); END;
${immutable}
DROP VIEW output_finalization_evidence;
${closable(finalization)}
DROP VIEW output_absence_evidence;
${closable(stoppedHistoryProjection)}
PRAGMA user_version=49;
`;
