/**
 * Schema 64 to 65 (decision 079), as SQLite migration 065: "Can manage" on a token, off for every existing one, and
 * the token an audit row was made with. The baseline adds the same columns after step 61's tables, which stay frozen.
 */
export const manageTokensStepSql = `
ALTER TABLE access_tokens ADD COLUMN can_manage bigint NOT NULL DEFAULT 0 CHECK(can_manage IN (0,1));
ALTER TABLE access_audit ADD COLUMN token_id text CHECK(token_id IS NULL OR length(token_id)=36);
`;
