/**
 * Decision 094: the protected environments an Owner or Admin allows a registered service account to run. No row for
 * any account at the upgrade, and none appears for an environment added later. Metadata migration 074.
 */
export const migration074 = `
CREATE TABLE access_service_account_environments (
 service_account_id TEXT NOT NULL CHECK(length(service_account_id)=36),
 environment_id TEXT NOT NULL CHECK(length(environment_id)=36),
 granted_at TEXT NOT NULL CHECK(length(granted_at)=24),
 PRIMARY KEY(service_account_id,environment_id),
 FOREIGN KEY(service_account_id) REFERENCES access_service_accounts(id) ON DELETE CASCADE);
PRAGMA user_version=74;
`;
