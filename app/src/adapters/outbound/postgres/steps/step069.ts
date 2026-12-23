/**
 * PostgreSQL migration step 69: SQLite migration 069, the columns of a browser sign-in connection and the registered
 * clients. The baseline runs it after step 68.
 */
export const connectionStepSql = `
ALTER TABLE access_tokens ADD COLUMN client_id text CHECK(client_id IS NULL OR length(client_id)=36);
ALTER TABLE access_tokens ADD COLUMN access_expires_at text CHECK(access_expires_at IS NULL OR length(access_expires_at)=24);
ALTER TABLE access_tokens ADD COLUMN refresh_family_sha256 text CHECK(refresh_family_sha256 IS NULL OR length(refresh_family_sha256)=43);
ALTER TABLE access_tokens ADD COLUMN refresh_sha256 text CHECK(refresh_sha256 IS NULL OR length(refresh_sha256)=43);
CREATE UNIQUE INDEX access_tokens_family ON access_tokens(refresh_family_sha256) WHERE refresh_family_sha256 IS NOT NULL;
CREATE TABLE oauth_clients (
 id text PRIMARY KEY CHECK(length(id)=36),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
 redirect_uris text NOT NULL CHECK(length(redirect_uris) BETWEEN 2 AND 4096),
 created_at text NOT NULL CHECK(length(created_at)=24));
`;
