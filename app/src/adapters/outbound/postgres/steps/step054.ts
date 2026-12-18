/**
 * PostgreSQL migration step 54, frozen: SQLite migration 054 (decision 064), the set-aside
 * attempts table with its triggers exactly as the schema-54 baseline created them. 3.0.0 created
 * PostgreSQL metadata at schema 53, so this step carries those installations forward.
 */
export const step054Sql = `
CREATE TABLE attempt_set_asides (
 attempt_id text PRIMARY KEY CHECK(length(attempt_id)=36 AND (attempt_id !~ '^.*[^0-9a-f-].*$')),
 run_id text NOT NULL CHECK(length(run_id)=36 AND (run_id !~ '^.*[^0-9a-f-].*$')),
 organization_id text NOT NULL CHECK(length(organization_id)=36 AND (organization_id !~ '^.*[^0-9a-f-].*$')),
 workspace_id text NOT NULL CHECK(length(workspace_id)=36 AND (workspace_id !~ '^.*[^0-9a-f-].*$')),
 reason text NOT NULL CHECK(reason IN ('event_history_mismatch','copy_release_mismatch','output_mismatch',
  'absence_mismatch','charge_mismatch','deletion_mismatch')),
 lane text NOT NULL CHECK(lane IN ('copy_release','retirement','reclaim','deletion','settlement')),
 set_aside_at text NOT NULL CHECK(length(set_aside_at)=24));
CREATE INDEX attempt_set_aside_run ON attempt_set_asides(organization_id,workspace_id,run_id);
CREATE TRIGGER attempt_set_aside_update BEFORE UPDATE ON attempt_set_asides FOR EACH ROW EXECUTE FUNCTION beetle_refuse('immutable set-aside attempt');
CREATE TRIGGER attempt_set_aside_retained BEFORE DELETE ON attempt_set_asides FOR EACH ROW EXECUTE FUNCTION beetle_refuse('retained set-aside attempt');
CREATE TRIGGER retention_funding_attempt_set_asides_insert BEFORE INSERT ON attempt_set_asides FOR EACH ROW WHEN (nullif(current_setting('beetle.retention', true), '') IS NOT NULL) EXECUTE FUNCTION beetle_refuse('outside retention reservation');
CREATE TRIGGER settlement_attempt_set_asides_insert BEFORE INSERT ON attempt_set_asides FOR EACH ROW WHEN (nullif(current_setting('beetle.settlement', true), '') IS NOT NULL) EXECUTE FUNCTION beetle_refuse('outside settlement ownership');
CREATE TRIGGER retention_funding_attempt_set_asides_update BEFORE UPDATE ON attempt_set_asides FOR EACH ROW WHEN (nullif(current_setting('beetle.retention', true), '') IS NOT NULL) EXECUTE FUNCTION beetle_refuse('outside retention reservation');
CREATE TRIGGER settlement_attempt_set_asides_update BEFORE UPDATE ON attempt_set_asides FOR EACH ROW WHEN (nullif(current_setting('beetle.settlement', true), '') IS NOT NULL) EXECUTE FUNCTION beetle_refuse('outside settlement ownership');
CREATE TRIGGER retention_funding_attempt_set_asides_delete BEFORE DELETE ON attempt_set_asides FOR EACH ROW WHEN (nullif(current_setting('beetle.retention', true), '') IS NOT NULL) EXECUTE FUNCTION beetle_refuse('outside retention reservation');
CREATE TRIGGER settlement_attempt_set_asides_delete BEFORE DELETE ON attempt_set_asides FOR EACH ROW WHEN (nullif(current_setting('beetle.settlement', true), '') IS NOT NULL) EXECUTE FUNCTION beetle_refuse('outside settlement ownership');
`;
