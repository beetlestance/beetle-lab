/** A random version-4 UUID text, as SQLite spells it; the PostgreSQL step uses gen_random_uuid(). */
const uuid =
  "lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-a'||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))";
const id = (column: string) => `typeof(${column})='text' AND length(${column})=36`;
const stamp = (column: string) => `typeof(${column})='text' AND length(${column})=24`;

/**
 * Decision 077: multi-user access. Users are the people an OpenID Connect provider admits, keyed by
 * issuer and subject; service accounts are the provider's machine identities that an Owner or Admin
 * registered; grants give either a Member or Viewer role in one workspace; sessions and personal
 * automation tokens (digest only) belong to a user; the audit rows record who acted. One row of
 * settings holds the default role of a new user and the owner claim. The installation's one
 * automation token (053) becomes a token of the owner, and the owner of 052 becomes the owner user.
 * The old `oidc_owner` and `automation_token` tables stay in the schema, unused. Metadata migration 061.
 */
export const migration061 = `
CREATE TABLE access_users (
 id TEXT PRIMARY KEY CHECK(${id('id')}),
 issuer TEXT NOT NULL CHECK(length(issuer) BETWEEN 1 AND 1024),
 subject TEXT NOT NULL CHECK(length(subject) BETWEEN 1 AND 255),
 email TEXT CHECK(email IS NULL OR length(email) BETWEEN 3 AND 254),
 name TEXT CHECK(name IS NULL OR length(name) BETWEEN 1 AND 256),
 role TEXT NOT NULL CHECK(role IN ('owner','admin','none')),
 disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
 created_at TEXT NOT NULL CHECK(${stamp('created_at')}),
 last_sign_in_at TEXT CHECK(last_sign_in_at IS NULL OR (${stamp('last_sign_in_at')})),
 UNIQUE(issuer,subject));
CREATE UNIQUE INDEX access_users_one_owner ON access_users(role) WHERE role='owner';
CREATE TABLE access_service_accounts (
 id TEXT PRIMARY KEY CHECK(${id('id')}),
 name TEXT NOT NULL UNIQUE CHECK(length(name) BETWEEN 1 AND 128),
 description TEXT NOT NULL CHECK(length(description)<=512),
 subject TEXT CHECK(subject IS NULL OR length(subject) BETWEEN 1 AND 255),
 client_id TEXT CHECK(client_id IS NULL OR length(client_id) BETWEEN 1 AND 255),
 disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
 created_at TEXT NOT NULL CHECK(${stamp('created_at')}),
 last_seen_at TEXT CHECK(last_seen_at IS NULL OR (${stamp('last_seen_at')})),
 CHECK(subject IS NOT NULL OR client_id IS NOT NULL));
CREATE UNIQUE INDEX access_service_accounts_subject ON access_service_accounts(subject) WHERE subject IS NOT NULL;
CREATE UNIQUE INDEX access_service_accounts_client ON access_service_accounts(client_id) WHERE client_id IS NOT NULL;
CREATE TABLE access_grants (
 principal_kind TEXT NOT NULL CHECK(principal_kind IN ('user','service_account')),
 principal_id TEXT NOT NULL CHECK(${id('principal_id')}),
 workspace_id TEXT NOT NULL CHECK(${id('workspace_id')}),
 role TEXT NOT NULL CHECK(role IN ('member','viewer')),
 granted_at TEXT NOT NULL CHECK(${stamp('granted_at')}),
 PRIMARY KEY(principal_kind,principal_id,workspace_id));
CREATE INDEX access_grants_workspace ON access_grants(workspace_id);
CREATE TABLE access_sessions (
 digest TEXT PRIMARY KEY CHECK(length(digest)=43),
 user_id TEXT NOT NULL REFERENCES access_users(id) ON DELETE CASCADE,
 csrf_token TEXT NOT NULL CHECK(length(csrf_token)=43),
 issued_at TEXT NOT NULL CHECK(${stamp('issued_at')}),
 expires_at TEXT NOT NULL CHECK(${stamp('expires_at')}));
CREATE INDEX access_sessions_user ON access_sessions(user_id);
CREATE TABLE access_tokens (
 id TEXT PRIMARY KEY CHECK(${id('id')}),
 user_id TEXT NOT NULL REFERENCES access_users(id),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
 prefix TEXT NOT NULL CHECK(length(prefix) BETWEEN 1 AND 16),
 token_sha256 TEXT NOT NULL UNIQUE CHECK(length(token_sha256)=43),
 created_at TEXT NOT NULL CHECK(${stamp('created_at')}),
 expires_at TEXT CHECK(expires_at IS NULL OR (${stamp('expires_at')})),
 last_used_at TEXT CHECK(last_used_at IS NULL OR (${stamp('last_used_at')})),
 revoked_at TEXT CHECK(revoked_at IS NULL OR (${stamp('revoked_at')})));
CREATE INDEX access_tokens_user ON access_tokens(user_id);
CREATE TABLE access_seen_machines (
 subject TEXT PRIMARY KEY CHECK(length(subject) BETWEEN 1 AND 255),
 client_id TEXT CHECK(client_id IS NULL OR length(client_id) BETWEEN 1 AND 255),
 display_name TEXT CHECK(display_name IS NULL OR length(display_name) BETWEEN 1 AND 256),
 first_seen_at TEXT NOT NULL CHECK(${stamp('first_seen_at')}),
 last_seen_at TEXT NOT NULL CHECK(${stamp('last_seen_at')}),
 attempts INTEGER NOT NULL CHECK(attempts>=1));
CREATE TABLE access_audit (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 at TEXT NOT NULL CHECK(${stamp('at')}),
 actor_kind TEXT NOT NULL CHECK(actor_kind IN ('user','service_account','system')),
 actor_id TEXT CHECK(actor_id IS NULL OR (${id('actor_id')})),
 actor_name TEXT CHECK(actor_name IS NULL OR length(actor_name)<=256),
 via TEXT NOT NULL CHECK(via IN ('local','session','token','idp_token')),
 action TEXT NOT NULL CHECK(length(action) BETWEEN 1 AND 64),
 target_kind TEXT CHECK(target_kind IS NULL OR length(target_kind)<=32),
 target_id TEXT CHECK(target_id IS NULL OR length(target_id)<=64),
 workspace_id TEXT CHECK(workspace_id IS NULL OR (${id('workspace_id')})),
 detail TEXT CHECK(detail IS NULL OR length(detail)<=512));
CREATE TABLE access_settings (
 id INTEGER PRIMARY KEY CHECK(id=1),
 default_role TEXT NOT NULL CHECK(default_role IN ('none','viewer')),
 owner_claim_issuer TEXT,
 owner_claim_email TEXT);
INSERT INTO access_settings(id,default_role,owner_claim_issuer,owner_claim_email)
 SELECT 1,'none',(SELECT issuer FROM oidc_owner WHERE id=1),(SELECT owner_email FROM oidc_owner WHERE id=1);
INSERT INTO access_users(id,issuer,subject,email,name,role,disabled,created_at)
 SELECT ${uuid},issuer,subject,email,name,'owner',0,claimed_at FROM oidc_owner WHERE id=1;
INSERT INTO access_users(id,issuer,subject,email,name,role,disabled,created_at)
 SELECT ${uuid},'beetle:local','owner',NULL,NULL,'owner',0,created_at FROM automation_token
 WHERE id=1 AND token_sha256 IS NOT NULL AND NOT EXISTS(SELECT 1 FROM oidc_owner);
INSERT INTO access_tokens(id,user_id,name,prefix,token_sha256,created_at)
 SELECT ${uuid},(SELECT id FROM access_users WHERE role='owner'),'Installation token (migrated)','legacy',token_sha256,created_at
 FROM automation_token WHERE id=1 AND token_sha256 IS NOT NULL;
PRAGMA user_version=61;
`;
