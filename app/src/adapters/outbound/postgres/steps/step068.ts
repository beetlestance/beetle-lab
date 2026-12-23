/**
 * PostgreSQL migration step 68: SQLite migration 068, a token's permissions in place of "Can manage". The baseline
 * runs it after step 65's columns, which stay frozen.
 */
export const tokenPermissionStepSql = `
ALTER TABLE access_tokens ADD COLUMN can_run bigint NOT NULL DEFAULT 0 CHECK(can_run IN (0,1));
ALTER TABLE access_tokens ADD COLUMN can_edit bigint NOT NULL DEFAULT 0 CHECK(can_edit IN (0,1));
ALTER TABLE access_tokens ADD COLUMN can_settings bigint NOT NULL DEFAULT 0 CHECK(can_settings IN (0,1));
ALTER TABLE access_tokens ADD COLUMN can_agents bigint NOT NULL DEFAULT 0 CHECK(can_agents IN (0,1));
UPDATE access_tokens SET can_run=1,can_edit=can_manage,can_settings=can_manage;
ALTER TABLE access_tokens DROP COLUMN can_manage;
`;
