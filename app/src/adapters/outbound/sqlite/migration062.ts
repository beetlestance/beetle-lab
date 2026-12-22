/**
 * Decision 077: who created each run, suite, saved revision, input and export. Only ids are stored;
 * display names are resolved on read, so a rename shows everywhere. Rows made before this migration,
 * and everything made under loopback access, have no row and keep reading as the administrator.
 * Metadata migration 062.
 */
export const migration062 = `
CREATE TABLE access_attribution (
 resource_kind TEXT NOT NULL CHECK(resource_kind IN ('run','suite','revision','input','export')),
 resource_id TEXT NOT NULL CHECK(length(resource_id)=36),
 principal_kind TEXT NOT NULL CHECK(principal_kind IN ('user','service_account')),
 principal_id TEXT NOT NULL CHECK(length(principal_id)=36),
 token_id TEXT CHECK(token_id IS NULL OR length(token_id)=36),
 PRIMARY KEY(resource_kind,resource_id));
PRAGMA user_version=62;
`;
