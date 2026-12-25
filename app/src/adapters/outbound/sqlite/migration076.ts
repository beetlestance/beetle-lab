/**
 * Decision 100: roles on an organisation, and Executor, Editor and an organisation's Admin. The stored `member` becomes
 * `editor`, which may do the same. "Viewer in every workspace" for new users is gone: whoever it covered, everyone
 * but the Owner and the installation Admins, gets the Viewer role on every organisation there is, so nobody sees
 * less; a higher role in one workspace still wins there. Decision 094: a service account keeps no permission for an
 * environment that is archived or no longer protected. Decision 101: audit entries are removed by age, so
 * how a token was made is kept on the token. `email_key` is what a person is added to an organisation by: the address
 * their last sign-in verified, with A to Z in lower case; null when it verified none. Metadata migration 076.
 */
export const migration076 = `
CREATE TABLE access_organization_grants (
 principal_kind TEXT NOT NULL CHECK(principal_kind IN ('user','service_account')),
 principal_id TEXT NOT NULL CHECK(length(principal_id)=36),
 organization_id TEXT NOT NULL CHECK(length(organization_id)=36),
 role TEXT NOT NULL CHECK(role IN ('viewer','executor','editor','admin')),
 granted_at TEXT NOT NULL CHECK(length(granted_at)=24),
 PRIMARY KEY(principal_kind,principal_id,organization_id),
 CHECK(role<>'admin' OR principal_kind='user'));
CREATE INDEX access_organization_grants_organization ON access_organization_grants(organization_id);
INSERT INTO access_organization_grants(principal_kind,principal_id,organization_id,role,granted_at)
 SELECT 'user',u.id,o.id,'viewer',strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM access_users u CROSS JOIN organizations o
 WHERE u.role='none' AND o.retired=0 AND EXISTS(SELECT 1 FROM access_settings WHERE id=1 AND default_role='viewer');
CREATE TABLE access_workspace_grants (
 principal_kind TEXT NOT NULL CHECK(principal_kind IN ('user','service_account')),
 principal_id TEXT NOT NULL CHECK(length(principal_id)=36),
 workspace_id TEXT NOT NULL CHECK(length(workspace_id)=36),
 role TEXT NOT NULL CHECK(role IN ('viewer','executor','editor')),
 granted_at TEXT NOT NULL CHECK(length(granted_at)=24),
 PRIMARY KEY(principal_kind,principal_id,workspace_id));
INSERT INTO access_workspace_grants(principal_kind,principal_id,workspace_id,role,granted_at)
 SELECT principal_kind,principal_id,workspace_id,CASE role WHEN 'member' THEN 'editor' ELSE role END,granted_at
 FROM access_grants;
DROP TABLE access_grants;
ALTER TABLE access_workspace_grants RENAME TO access_grants;
CREATE INDEX access_grants_workspace ON access_grants(workspace_id);
ALTER TABLE access_settings DROP COLUMN default_role;
DELETE FROM access_service_account_environments WHERE NOT EXISTS(
 SELECT 1 FROM environments e JOIN environment_versions v ON v.environment_id=e.id AND v.version=e.version
 WHERE e.id=access_service_account_environments.environment_id AND e.archived_at IS NULL
 AND (e.type='prod' OR (e.type='stage' AND json_extract(v.document_json,'$.confirm')=1)));
CREATE INDEX access_audit_at ON access_audit(at);
ALTER TABLE access_tokens ADD COLUMN session_made INTEGER NOT NULL DEFAULT 0 CHECK(session_made IN (0,1));
UPDATE access_tokens SET session_made=1 WHERE EXISTS(SELECT 1 FROM access_audit a
 WHERE a.action='token.create' AND a.target_id=access_tokens.id AND a.via='session');
ALTER TABLE access_users ADD COLUMN email_key TEXT;
UPDATE access_users SET email_key=lower(email) WHERE email IS NOT NULL;
CREATE INDEX access_users_email_key ON access_users(email_key);
PRAGMA user_version=76;
`;
