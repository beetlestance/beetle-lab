/**
 * Decision 057: once a performance Run is finalised, the backend acknowledges it to the agent by
 * sending the ordinary retirement request under a deterministic release identity, and the agent
 * deletes its staging and output copy. One row per attempt records that release: `pending` before
 * the first request, `cleaned` once the agent replied with its cleanup receipt. The row is never
 * charged: under 512 bytes, it is funded by the original's existing backend cleanup-control slack
 * (4096 bytes, migration 021). Only the settlement purge of that exact attempt may delete it.
 * No backfill: the release scanner also finds Runs finalised before this schema.
 * Metadata migration 051, after 049 (event closures, decision 055) and 050 (decision 056).
 */
const finalised = `(EXISTS(SELECT 1 FROM execution_output_finalizations f WHERE f.attempt_id=NEW.attempt_id
   AND f.run_id=NEW.run_id AND f.organization_id=NEW.organization_id AND f.workspace_id=NEW.workspace_id)
 OR EXISTS(SELECT 1 FROM execution_output_absence_finalizations f WHERE f.attempt_id=NEW.attempt_id
   AND f.run_id=NEW.run_id AND f.organization_id=NEW.organization_id AND f.workspace_id=NEW.workspace_id))`;
const immutable = (event: string) => `CREATE TRIGGER settlement_output_copy_releases_${event.toLowerCase()}
 BEFORE ${event} ON output_copy_releases WHEN backend_settlement_active()=1
 BEGIN SELECT RAISE(ABORT,'settlement original immutable');END;`;
export const migration051 = `
CREATE TABLE output_copy_releases (
 attempt_id TEXT PRIMARY KEY REFERENCES attempts(id),
 run_id TEXT NOT NULL UNIQUE, organization_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
 release_id TEXT NOT NULL UNIQUE CHECK(typeof(release_id)='text' AND length(release_id)=36
   AND release_id NOT GLOB '*[^0-9a-f-]*'),
 state TEXT NOT NULL CHECK(state IN ('pending','cleaned'))
);
CREATE TRIGGER output_copy_release_insert BEFORE INSERT ON output_copy_releases
 WHEN NEW.state!='pending' OR NOT ${finalised}
 BEGIN SELECT RAISE(ABORT,'copy release needs a finalised original'); END;
CREATE TRIGGER output_copy_release_update BEFORE UPDATE ON output_copy_releases
 WHEN NEW.attempt_id IS NOT OLD.attempt_id OR NEW.run_id IS NOT OLD.run_id
 OR NEW.organization_id IS NOT OLD.organization_id OR NEW.workspace_id IS NOT OLD.workspace_id
 OR NEW.release_id IS NOT OLD.release_id OR OLD.state!='pending' OR NEW.state!='cleaned'
 BEGIN SELECT RAISE(ABORT,'immutable copy release'); END;
CREATE TRIGGER output_copy_release_retained BEFORE DELETE ON output_copy_releases
 WHEN backend_settlement_delete('output_copy_releases',OLD.attempt_id) IS NOT 1
 BEGIN SELECT RAISE(ABORT,'retained copy release'); END;
${immutable('INSERT')}
${immutable('UPDATE')}
PRAGMA user_version=51;
`;
