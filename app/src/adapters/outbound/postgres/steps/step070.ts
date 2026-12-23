/**
 * PostgreSQL migration step 70: SQLite migration 070, a personal agent's owner and a run's chosen agent. The baseline
 * runs each half with the domain that creates its table.
 */
export const agentOwnerStepSql = `
ALTER TABLE agents ADD COLUMN owner_user_id text CHECK(owner_user_id IS NULL OR length(owner_user_id)=36);
CREATE TABLE personal_agents_off (workspace_id text PRIMARY KEY CHECK(length(workspace_id)=36));
`;
export const runChoiceStepSql = `
ALTER TABLE runs ADD COLUMN run_on_json text CHECK(run_on_json IS NULL OR length(run_on_json) BETWEEN 2 AND 512);
`;
