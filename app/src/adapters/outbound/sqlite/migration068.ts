/**
 * Decision 081: a token's permissions replace decision 079's "Can manage". Every token keeps what it had: Run tests
 * for all, Edit suites and Change settings where it could manage, and none may manage agents. Metadata migration 068.
 */
export const tokenPermissionColumns = `
ALTER TABLE access_tokens ADD COLUMN can_run INTEGER NOT NULL DEFAULT 0 CHECK(can_run IN (0,1));
ALTER TABLE access_tokens ADD COLUMN can_edit INTEGER NOT NULL DEFAULT 0 CHECK(can_edit IN (0,1));
ALTER TABLE access_tokens ADD COLUMN can_settings INTEGER NOT NULL DEFAULT 0 CHECK(can_settings IN (0,1));
ALTER TABLE access_tokens ADD COLUMN can_agents INTEGER NOT NULL DEFAULT 0 CHECK(can_agents IN (0,1));
UPDATE access_tokens SET can_run=1,can_edit=can_manage,can_settings=can_manage;
ALTER TABLE access_tokens DROP COLUMN can_manage;
`;
export const migration068 = `${tokenPermissionColumns}PRAGMA user_version=68;
`;
