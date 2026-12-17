import { TRIGGER_ABORT_SQLSTATE, guardFlag, quoteText } from '../dialect.js';

/**
 * Shared baseline objects, created before any domain: the schema-number row and the plpgsql
 * helpers that every domain's triggers call. Domain files only add tables, indexes, functions
 * and triggers, so P4b and P4c append files without editing these.
 */
export const commonSql = `
CREATE TABLE beetle_meta (
 id bigint PRIMARY KEY CHECK(id=1), schema_version bigint NOT NULL CHECK(schema_version>=1));
-- P3 GuardState: the transaction-local frame flag, NULL when the guard is clear.
CREATE FUNCTION beetle_guard(guard text) RETURNS text LANGUAGE sql STABLE AS
 $$ SELECT nullif(current_setting('beetle.'||guard, true), '') $$;
-- SQLite RAISE(ABORT, message).
CREATE FUNCTION beetle_abort(message text) RETURNS void LANGUAGE plpgsql AS
 $$ BEGIN RAISE EXCEPTION USING ERRCODE='${TRIGGER_ABORT_SQLSTATE}', MESSAGE=message; END $$;
-- An unconditional refusal (TG_ARGV[0] is the message); triggers put SQLite's WHEN in their own WHEN.
CREATE FUNCTION beetle_refuse() RETURNS trigger LANGUAGE plpgsql AS
 $$ BEGIN PERFORM beetle_abort(TG_ARGV[0]); RETURN NULL; END $$;
-- The *_deleted_identity triggers of organizations, workspaces, folders and settings.
CREATE FUNCTION beetle_deleted_identity() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM namespace_deletions WHERE id=lower(NEW.id) OR root_id=lower(NEW.id) OR settings_id=lower(NEW.id))
 THEN PERFORM beetle_abort('deleted namespace identity'); END IF;
 RETURN NEW; END $$;
-- The *_retired_workspace triggers of folders, suites, suite_revisions and input_blobs.
CREATE FUNCTION beetle_retired_workspace() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM workspaces w WHERE w.id=NEW.workspace_id AND w.organization_id=NEW.organization_id AND w.retired=1)
 THEN PERFORM beetle_abort('retired workspace'); END IF;
 RETURN NEW; END $$;
`;

/** `BEFORE INSERT`, `AFTER UPDATE OF a,b` and so on. */
export type TriggerTiming = `${'BEFORE' | 'AFTER'} ${'INSERT' | 'UPDATE' | 'DELETE'}${string}`;

/** A row trigger that refuses with `message`, optionally only `when` (a WHEN without subqueries). */
export function refuse(name: string, timing: TriggerTiming, table: string, message: string, when?: string): string {
  const condition = when ? ` WHEN (${when})` : '';
  return `CREATE TRIGGER ${name} ${timing} ON ${table} FOR EACH ROW${condition} EXECUTE FUNCTION beetle_refuse(${quoteText(message)});\n`;
}

/** A row trigger calling a function the domain file defines. */
export function row(name: string, timing: TriggerTiming, table: string, fn: string, when?: string): string {
  const condition = when ? ` WHEN (${when})` : '';
  return `CREATE TRIGGER ${name} ${timing} ON ${table} FOR EACH ROW${condition} EXECUTE FUNCTION ${fn}();\n`;
}

/** The two identity triggers every namespace table and settings carry. */
export function deletedIdentity(table: string): string {
  return (
    row(`${table}_deleted_identity`, 'BEFORE INSERT', table, 'beetle_deleted_identity') +
    row(`${table}_deleted_identity_update`, 'BEFORE UPDATE OF id', table, 'beetle_deleted_identity')
  );
}

/** A guard is open (SQLite `retention_metadata_active()=1`, `backend_settlement_active()=1`). */
export function guardOpen(guard: 'retention' | 'settlement'): string {
  return `${guardFlag(guard)} IS NOT NULL`;
}

/**
 * A guard is open in any phase but `allowed`. This replaces a SQLite callback that compared the
 * exact row with the prepared frame, where no row key names the row (counters, receipts, retention
 * files): Postgres sees only the phase, and P3's executors check the row before writing it. Rows a
 * key names use `guardOutsideRow` (`phases.ts`).
 */
export function guardOutside(guard: 'retention' | 'settlement', allowed: readonly string[]): string {
  return `${guardFlag(guard)} NOT IN (${allowed.map(quoteText).join(',')})`;
}

const RETENTION = 'outside retention reservation';
const SETTLEMENT = 'outside settlement ownership';
const EVENTS = ['insert', 'update', 'delete'] as const;
type FrameEvent = (typeof EVENTS)[number];

/**
 * The frame fences each owner table carries: `retention_funding_<table>_<event>` and
 * `settlement_<table>_<event>`, refusing any write while that guard is open. `skip` names the
 * triggers a domain writes by hand because SQLite gives them another condition or none.
 */
export function frameFences(table: string, skip: readonly string[] = []): string {
  const fence = (guard: 'retention' | 'settlement', name: string, event: FrameEvent, message: string) =>
    skip.includes(name)
      ? ''
      : refuse(name, `BEFORE ${event.toUpperCase() as Uppercase<FrameEvent>}`, table, message, guardOpen(guard));
  return EVENTS.map(
    (event) =>
      fence('retention', `retention_funding_${table}_${event}`, event, RETENTION) +
      fence('settlement', `settlement_${table}_${event}`, event, SETTLEMENT),
  ).join('');
}
