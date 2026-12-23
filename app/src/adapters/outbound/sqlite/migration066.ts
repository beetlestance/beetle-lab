/**
 * Where each run ran, copied at its claim: agent id, kind and name, and the daemon host's CPU,
 * memory, architecture, operating system and Docker version. Null for every run claimed before,
 * which is shown as not recorded. Metadata migration 066.
 */
export const hostColumn = `
ALTER TABLE execution_records ADD COLUMN host_json TEXT CHECK(host_json IS NULL OR length(host_json) BETWEEN 2 AND 1024);
`;
export const migration066 = `${hostColumn}PRAGMA user_version=66;
`;
