import { byteLength, jsonText, jsonValid } from '../dialect.js';
import { refuse, row } from './common.js';
import { originalFences, outsidePurge, purgedOriginal } from './originals.js';

/**
 * Domain (b), events: event_cursors, run_events and event_closures. The append check
 * (run_event_insert reads the execution_output_charges view), the closure checks and the
 * finalization fences read domain (c) objects and are in `after-c.ts`.
 */
const REASONS = "('cursor_expired','quota_exhausted','missing_receipt','replay_conflict')";

const tables = `
CREATE TABLE event_cursors (
 attempt_id text PRIMARY KEY, run_id text NOT NULL, organization_id text NOT NULL, workspace_id text NOT NULL,
 intent_digest text NOT NULL, journal_authority text NOT NULL, generation bigint NOT NULL CHECK(generation=1),
 durable_through bigint NOT NULL DEFAULT 0 CHECK(durable_through BETWEEN 0 AND 65536),
 ack_confirmed_through bigint NOT NULL DEFAULT 0,
 event_count bigint NOT NULL DEFAULT 0,
 retained_bytes bigint NOT NULL DEFAULT 0 CHECK(retained_bytes BETWEEN 0 AND 67108864),
 coverage text NOT NULL DEFAULT 'contiguous' CHECK(coverage IN ('contiguous','partial')),
 blocked_reason text CHECK(blocked_reason IN ${REASONS}),
 retained_start_seq bigint CHECK(retained_start_seq IS NULL OR retained_start_seq BETWEEN 0 AND 9007199254740991),
 CHECK(ack_confirmed_through BETWEEN 0 AND durable_through),
 CHECK(event_count BETWEEN 0 AND 65536 AND event_count=durable_through),
 CHECK((blocked_reason IS NOT DISTINCT FROM 'cursor_expired' AND retained_start_seq IS NOT NULL AND coverage='partial'
  AND retained_start_seq>durable_through AND retained_start_seq-durable_through>1) OR
  (blocked_reason IS DISTINCT FROM 'cursor_expired' AND retained_start_seq IS NULL AND coverage='contiguous')),
 UNIQUE(attempt_id,generation),
 FOREIGN KEY(attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,generation)
 REFERENCES execution_records(attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,acknowledged_generation));
CREATE TABLE run_events (
 attempt_id text NOT NULL, generation bigint NOT NULL CHECK(generation=1),
 seq bigint NOT NULL CHECK(seq BETWEEN 1 AND 65536),
 canonical_json text NOT NULL CHECK(${jsonValid('canonical_json')} AND ${byteLength('canonical_json')}<=66048),
 charged_bytes bigint NOT NULL CHECK(charged_bytes=${byteLength('canonical_json')}+128),
 cumulative_bytes bigint NOT NULL CHECK(cumulative_bytes BETWEEN charged_bytes AND 67108864),
 PRIMARY KEY(attempt_id,generation,seq),
 FOREIGN KEY(attempt_id,generation) REFERENCES event_cursors(attempt_id,generation));
CREATE INDEX run_events_runtime ON run_events(attempt_id,generation,seq)
 WHERE ${jsonText('canonical_json', '$.kind')} IN ('runtime.started','runtime.exited');
CREATE TABLE event_closures (
 attempt_id text PRIMARY KEY, generation bigint NOT NULL CHECK(generation=1),
 reason text NOT NULL CHECK(reason IN ${REASONS}),
 durable_through bigint NOT NULL CHECK(durable_through BETWEEN 0 AND 65536),
 closed_through bigint NOT NULL,
 ack_confirmed_through bigint NOT NULL DEFAULT 0,
 CHECK(closed_through BETWEEN durable_through AND 9007199254740991),
 CHECK(ack_confirmed_through IN (0,closed_through) AND (reason<>'missing_receipt' OR ack_confirmed_through=0)),
 FOREIGN KEY(attempt_id,generation) REFERENCES event_cursors(attempt_id,generation));
`;

const functions = `
CREATE FUNCTION event_cursor_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM event_cursors WHERE attempt_id=NEW.attempt_id)
 THEN PERFORM beetle_abort('retained event cursor'); END IF;
 IF NEW.durable_through<>0 OR NEW.ack_confirmed_through<>0 OR NEW.event_count<>0 OR NEW.retained_bytes<>0
  OR NEW.coverage<>'contiguous' OR NEW.blocked_reason IS NOT NULL OR NEW.retained_start_seq IS NOT NULL
 THEN PERFORM beetle_abort('new event cursor requires zero authority'); END IF;
 IF NOT EXISTS(SELECT 1 FROM execution_records e JOIN attempt_output_allocations a ON a.attempt_id=e.attempt_id
  WHERE e.attempt_id=NEW.attempt_id AND e.run_id=NEW.run_id AND e.organization_id=NEW.organization_id
  AND e.workspace_id=NEW.workspace_id AND e.intent_digest=NEW.intent_digest AND e.journal_authority=NEW.journal_authority
  AND e.acknowledged_generation=NEW.generation AND e.event_pending=1
  AND a.run_id=e.run_id AND a.organization_id=e.organization_id AND a.workspace_id=e.workspace_id)
 THEN PERFORM beetle_abort('event cursor requires retained original'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION event_cursor_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.attempt_id IS DISTINCT FROM OLD.attempt_id OR NEW.run_id IS DISTINCT FROM OLD.run_id
  OR NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
  OR NEW.intent_digest IS DISTINCT FROM OLD.intent_digest OR NEW.journal_authority IS DISTINCT FROM OLD.journal_authority
  OR NEW.generation IS DISTINCT FROM OLD.generation
 THEN PERFORM beetle_abort('immutable event binding'); END IF;
 IF NEW.durable_through<OLD.durable_through OR NEW.ack_confirmed_through<OLD.ack_confirmed_through
  OR NEW.event_count<OLD.event_count OR NEW.retained_bytes<OLD.retained_bytes
  OR (OLD.blocked_reason IS NOT NULL AND NEW.blocked_reason IS DISTINCT FROM OLD.blocked_reason)
  OR (OLD.retained_start_seq IS NOT NULL AND NEW.retained_start_seq IS DISTINCT FROM OLD.retained_start_seq)
  OR (OLD.coverage='partial' AND NEW.coverage<>'partial')
 THEN PERFORM beetle_abort('monotonic event custody'); END IF;
 IF (NEW.event_count<>OLD.event_count OR NEW.retained_bytes<>OLD.retained_bytes)
  AND (NEW.event_count<>OLD.event_count+1 OR NOT EXISTS(SELECT 1 FROM run_events r
   WHERE r.attempt_id=NEW.attempt_id AND r.generation=NEW.generation AND r.seq=NEW.event_count
   AND r.cumulative_bytes=NEW.retained_bytes AND r.charged_bytes=NEW.retained_bytes-OLD.retained_bytes))
 THEN PERFORM beetle_abort('event counters require immutable row'); END IF;
 IF NEW.durable_through<>OLD.durable_through AND NEW.durable_through<>NEW.event_count
 THEN PERFORM beetle_abort('durable event prefix requires complete append'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION run_event_count() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE event_cursors SET event_count=NEW.seq,durable_through=NEW.seq,retained_bytes=NEW.cumulative_bytes
  WHERE attempt_id=NEW.attempt_id AND generation=NEW.generation;
 RETURN NULL; END $$;
`;

const triggers =
  row('event_cursor_insert', 'BEFORE INSERT', 'event_cursors', 'event_cursor_insert') +
  row('event_cursor_update', 'BEFORE UPDATE', 'event_cursors', 'event_cursor_update') +
  purgedOriginal('event_cursors', 'event_cursor_retained') +
  row('run_event_count', 'AFTER INSERT', 'run_events', 'run_event_count') +
  refuse('run_event_immutable', 'BEFORE UPDATE', 'run_events', 'immutable event record') +
  purgedOriginal('run_events', 'run_event_retained') +
  refuse(
    'event_closure_retained',
    'BEFORE DELETE',
    'event_closures',
    'retained event closure',
    outsidePurge('event_closures'),
  ) +
  originalFences('event_closures', { retention: false, settlementDelete: false });

export const eventsSql = tables + functions + triggers;
