/**
 * The most one run can hold on each agent, from its latest capacity report, kept so an agent that
 * is offline still counts when a run is sized. Null until the agent reports. Metadata migration 067.
 */
export const agentSizeColumns = `
ALTER TABLE agents ADD COLUMN run_cpu_millis INTEGER CHECK(run_cpu_millis IS NULL OR run_cpu_millis>=0);
ALTER TABLE agents ADD COLUMN run_memory_bytes INTEGER CHECK(run_memory_bytes IS NULL OR run_memory_bytes>=0);
`;
export const migration067 = `${agentSizeColumns}PRAGMA user_version=67;
`;
