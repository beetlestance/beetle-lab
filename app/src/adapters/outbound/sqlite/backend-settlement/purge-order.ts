import { EVENT_MAX_RETAINED_ROWS } from '../../../../ports/events.js';
/** Exact original keys; deferred cyclic FKs remain enforced at COMMIT. */
export const purgeOrder024 = [
  ['backend_output_cleanup_acks', 'deletion_id', 'deletion', 1],
  ['output_deletion_files', 'deletion_id', 'deletion', 128],
  ['output_deletion_intents', 'id', 'deletion', 1],
  ['execution_output_finalizations', 'attempt_id', 'attempt', 1],
  ['execution_output_absence_finalizations', 'attempt_id', 'attempt', 1],
  ['execution_output_absences', 'attempt_id', 'attempt', 1],
  ['execution_output_payloads', 'attempt_id', 'attempt', 1],
  ['execution_output_slots', 'attempt_id', 'attempt', 128],
  ['execution_output_sources', 'attempt_id', 'attempt', 1],
  ['run_events', 'attempt_id', 'attempt', EVENT_MAX_RETAINED_ROWS],
  ['event_cursors', 'attempt_id', 'attempt', 1],
  ['attempt_output_allocations', 'attempt_id', 'attempt', 1],
  ['execution_records', 'attempt_id', 'attempt', 1],
  ['dispatch_outbox', 'attempt_id', 'attempt', 0],
  ['execution_orders', 'attempt_id', 'attempt', 1],
  ['backend_cleanup_controls', 'attempt_id', 'attempt', 1],
  ['attempts', 'id', 'attempt', 1],
  ['execution_intents', 'attempt_id', 'attempt', 1],
  ['runs', 'id', 'run', 1],
] as const;
export const purgeOrder = [
  // Migration 047: a noted Run's postings, then its note (at most 4094 distinct terms).
  ['history_note_grams', 'run_id', 'run', 4094],
  ['run_notes', 'run_id', 'run', 1],
  ['execution_source_stopped_history', 'attempt_id', 'attempt', 1],
  ['execution_stopped_history', 'attempt_id', 'attempt', 1],
  // Migration 049: a closed event log's closure, before its cursor.
  ['event_closures', 'attempt_id', 'attempt', 1],
  // Migration 051 (decision 057): the attempt's copy release, if one was sent.
  ['output_copy_releases', 'attempt_id', 'attempt', 1],
  ...purgeOrder024,
] as const;
export type PurgeTable = (typeof purgeOrder)[number][0];
export interface OriginalIds {
  readonly deletion: string;
  readonly attempt: string;
  readonly run: string;
}
