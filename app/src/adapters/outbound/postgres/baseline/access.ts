import { manageTokensStepSql } from '../steps/step065.js';
import { tokenPermissionStepSql } from '../steps/step068.js';
import { connectionStepSql } from '../steps/step069.js';
/**
 * Domain (a): SQLite migration 061 (decision 077), multi-user access: users, registered service
 * accounts, per-workspace grants, sessions, personal automation tokens (digest only), the seen machine
 * identities, the audit rows and the one settings row. Step 61 reuses the tables.
 */
const id = (column: string) => `length(${column})=36`;
const stamp = (column: string) => `length(${column})=24`;

export const accessTablesSql = `
CREATE TABLE access_users (
 id text PRIMARY KEY CHECK(${id('id')}),
 issuer text NOT NULL CHECK(length(issuer) BETWEEN 1 AND 1024),
 subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 255),
 email text CHECK(email IS NULL OR length(email) BETWEEN 3 AND 254),
 name text CHECK(name IS NULL OR length(name) BETWEEN 1 AND 256),
 role text NOT NULL CHECK(role IN ('owner','admin','none')),
 disabled bigint NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
 created_at text NOT NULL CHECK(${stamp('created_at')}),
 last_sign_in_at text CHECK(last_sign_in_at IS NULL OR ${stamp('last_sign_in_at')}),
 UNIQUE(issuer,subject));
CREATE UNIQUE INDEX access_users_one_owner ON access_users(role) WHERE role='owner';
CREATE TABLE access_service_accounts (
 id text PRIMARY KEY CHECK(${id('id')}),
 name text NOT NULL UNIQUE CHECK(length(name) BETWEEN 1 AND 128),
 description text NOT NULL CHECK(length(description)<=512),
 subject text CHECK(subject IS NULL OR length(subject) BETWEEN 1 AND 255),
 client_id text CHECK(client_id IS NULL OR length(client_id) BETWEEN 1 AND 255),
 disabled bigint NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
 created_at text NOT NULL CHECK(${stamp('created_at')}),
 last_seen_at text CHECK(last_seen_at IS NULL OR ${stamp('last_seen_at')}),
 CHECK(subject IS NOT NULL OR client_id IS NOT NULL));
CREATE UNIQUE INDEX access_service_accounts_subject ON access_service_accounts(subject) WHERE subject IS NOT NULL;
CREATE UNIQUE INDEX access_service_accounts_client ON access_service_accounts(client_id) WHERE client_id IS NOT NULL;
CREATE TABLE access_grants (
 principal_kind text NOT NULL CHECK(principal_kind IN ('user','service_account')),
 principal_id text NOT NULL CHECK(${id('principal_id')}),
 workspace_id text NOT NULL CHECK(${id('workspace_id')}),
 role text NOT NULL CHECK(role IN ('member','viewer')),
 granted_at text NOT NULL CHECK(${stamp('granted_at')}),
 PRIMARY KEY(principal_kind,principal_id,workspace_id));
CREATE INDEX access_grants_workspace ON access_grants(workspace_id);
CREATE TABLE access_sessions (
 digest text PRIMARY KEY CHECK(length(digest)=43),
 user_id text NOT NULL REFERENCES access_users(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
 csrf_token text NOT NULL CHECK(length(csrf_token)=43),
 issued_at text NOT NULL CHECK(${stamp('issued_at')}),
 expires_at text NOT NULL CHECK(${stamp('expires_at')}));
CREATE INDEX access_sessions_user ON access_sessions(user_id);
CREATE TABLE access_tokens (
 id text PRIMARY KEY CHECK(${id('id')}),
 user_id text NOT NULL REFERENCES access_users(id) DEFERRABLE INITIALLY IMMEDIATE,
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
 prefix text NOT NULL CHECK(length(prefix) BETWEEN 1 AND 16),
 token_sha256 text NOT NULL UNIQUE CHECK(length(token_sha256)=43),
 created_at text NOT NULL CHECK(${stamp('created_at')}),
 expires_at text CHECK(expires_at IS NULL OR ${stamp('expires_at')}),
 last_used_at text CHECK(last_used_at IS NULL OR ${stamp('last_used_at')}),
 revoked_at text CHECK(revoked_at IS NULL OR ${stamp('revoked_at')}));
CREATE INDEX access_tokens_user ON access_tokens(user_id);
CREATE TABLE access_seen_machines (
 subject text PRIMARY KEY CHECK(length(subject) BETWEEN 1 AND 255),
 client_id text CHECK(client_id IS NULL OR length(client_id) BETWEEN 1 AND 255),
 display_name text CHECK(display_name IS NULL OR length(display_name) BETWEEN 1 AND 256),
 first_seen_at text NOT NULL CHECK(${stamp('first_seen_at')}),
 last_seen_at text NOT NULL CHECK(${stamp('last_seen_at')}),
 attempts bigint NOT NULL CHECK(attempts>=1));
CREATE TABLE access_audit (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 at text NOT NULL CHECK(${stamp('at')}),
 actor_kind text NOT NULL CHECK(actor_kind IN ('user','service_account','system')),
 actor_id text CHECK(actor_id IS NULL OR ${id('actor_id')}),
 actor_name text CHECK(actor_name IS NULL OR length(actor_name)<=256),
 via text NOT NULL CHECK(via IN ('local','session','token','idp_token')),
 action text NOT NULL CHECK(length(action) BETWEEN 1 AND 64),
 target_kind text CHECK(target_kind IS NULL OR length(target_kind)<=32),
 target_id text CHECK(target_id IS NULL OR length(target_id)<=64),
 workspace_id text CHECK(workspace_id IS NULL OR ${id('workspace_id')}),
 detail text CHECK(detail IS NULL OR length(detail)<=512));
CREATE TABLE access_settings (
 id bigint PRIMARY KEY CHECK(id=1),
 default_role text NOT NULL CHECK(default_role IN ('none','viewer')),
 owner_claim_issuer text,
 owner_claim_email text);
`;

/** SQLite migration 062: who created each run, suite, revision, input and export. */
export const attributionTableSql = `
CREATE TABLE access_attribution (
 resource_kind text NOT NULL CHECK(resource_kind IN ('run','suite','revision','input','export')),
 resource_id text NOT NULL CHECK(${id('resource_id')}),
 principal_kind text NOT NULL CHECK(principal_kind IN ('user','service_account')),
 principal_id text NOT NULL CHECK(${id('principal_id')}),
 token_id text CHECK(token_id IS NULL OR ${id('token_id')}),
 PRIMARY KEY(resource_kind,resource_id));
`;

/** A fresh database has no owner claim to carry over. */
export const accessSql = `${accessTablesSql}${attributionTableSql}${manageTokensStepSql}${tokenPermissionStepSql}${connectionStepSql}INSERT INTO access_settings(id,default_role) VALUES(1,'none');\n`;
