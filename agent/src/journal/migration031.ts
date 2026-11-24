/** Durable live CPU/memory pool policy (resources contract, live capacity policy). */
export const migration031 = `
ALTER TABLE admission_settings ADD COLUMN capacity_policy_json TEXT
  CHECK(capacity_policy_json IS NULL OR length(CAST(capacity_policy_json AS BLOB))<=65536);
PRAGMA user_version=31;
`;
