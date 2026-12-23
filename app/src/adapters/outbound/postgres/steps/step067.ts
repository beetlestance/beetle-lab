/** PostgreSQL migration step 67: SQLite migration 067, the most one run can hold on each agent. */
export const agentSizeStepSql = `
ALTER TABLE agents ADD COLUMN run_cpu_millis bigint CHECK(run_cpu_millis IS NULL OR run_cpu_millis>=0);
ALTER TABLE agents ADD COLUMN run_memory_bytes bigint CHECK(run_memory_bytes IS NULL OR run_memory_bytes>=0);
`;
