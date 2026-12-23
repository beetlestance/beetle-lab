/**
 * Decision 079: a personal token may carry "Can manage", off for every token that already exists, and an audit row
 * names the token that acted. Older audit rows name none. Metadata migration 065.
 */
export const manageTokenColumns = `
ALTER TABLE access_tokens ADD COLUMN can_manage INTEGER NOT NULL DEFAULT 0 CHECK(can_manage IN (0,1));
ALTER TABLE access_audit ADD COLUMN token_id TEXT CHECK(token_id IS NULL OR length(token_id)=36);
`;
export const migration065 = `${manageTokenColumns}PRAGMA user_version=65;
`;
