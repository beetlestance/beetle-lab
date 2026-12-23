/** PostgreSQL migration step 66: SQLite migration 066, where each run ran. */
export const hostStepSql = `
ALTER TABLE execution_records ADD COLUMN host_json text CHECK(host_json IS NULL OR length(host_json) BETWEEN 2 AND 1024);
`;
