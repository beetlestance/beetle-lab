/**
 * Decision 082: browser sign-in for MCP. A connection is a token row with a client, so lists, revocation, roles and the
 * audit treat both alike; only digests are kept. `oauth_clients` holds what clients registered. Metadata migration 069.
 */
export const connectionSchema = `
ALTER TABLE access_tokens ADD COLUMN client_id TEXT CHECK(client_id IS NULL OR length(client_id)=36);
ALTER TABLE access_tokens ADD COLUMN access_expires_at TEXT CHECK(access_expires_at IS NULL OR length(access_expires_at)=24);
ALTER TABLE access_tokens ADD COLUMN refresh_family_sha256 TEXT CHECK(refresh_family_sha256 IS NULL OR length(refresh_family_sha256)=43);
ALTER TABLE access_tokens ADD COLUMN refresh_sha256 TEXT CHECK(refresh_sha256 IS NULL OR length(refresh_sha256)=43);
CREATE UNIQUE INDEX access_tokens_family ON access_tokens(refresh_family_sha256) WHERE refresh_family_sha256 IS NOT NULL;
CREATE TABLE oauth_clients (
 id TEXT PRIMARY KEY CHECK(length(id)=36),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
 redirect_uris TEXT NOT NULL CHECK(length(redirect_uris) BETWEEN 2 AND 4096),
 created_at TEXT NOT NULL CHECK(length(created_at)=24));
`;
export const migration069 = `${connectionSchema}PRAGMA user_version=69;
`;
