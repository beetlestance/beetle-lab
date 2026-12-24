/** PostgreSQL migration step 74: SQLite migration 074, what a service account may run (decision 094). */
export const accountEnvironmentStepSql = `
CREATE TABLE access_service_account_environments (
 service_account_id text NOT NULL CHECK(length(service_account_id)=36),
 environment_id text NOT NULL CHECK(length(environment_id)=36),
 granted_at text NOT NULL CHECK(length(granted_at)=24),
 PRIMARY KEY(service_account_id,environment_id),
 FOREIGN KEY(service_account_id) REFERENCES access_service_accounts(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE);
`;
