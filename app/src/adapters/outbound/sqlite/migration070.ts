/**
 * Decision 083: an agent may belong to one person, a run keeps which agent its starter chose, and a workspace may turn
 * personal agents off (a row). Everything that exists stays as it was: shared agents, label rules, personal agents
 * allowed. Metadata migration 070.
 */
export const migration070 = `
ALTER TABLE agents ADD COLUMN owner_user_id TEXT CHECK(owner_user_id IS NULL OR length(owner_user_id)=36);
ALTER TABLE runs ADD COLUMN run_on_json TEXT CHECK(run_on_json IS NULL OR length(run_on_json) BETWEEN 2 AND 512);
CREATE TABLE personal_agents_off (workspace_id TEXT PRIMARY KEY CHECK(length(workspace_id)=36));
PRAGMA user_version=70;
`;
