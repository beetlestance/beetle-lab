/**
 * PostgreSQL migration step 76: SQLite migration 076, roles on an organisation (decision 100) and the end of leftover
 * permissions for environments (decision 094), and what removing audit entries by age needs (decision 101), and the address people are added by. The
 * baseline runs the same script after its namespaces, access and environment tables, where there is nothing to carry over.
 */
export const organizationRoleStepSql = `
CREATE TABLE access_organization_grants (
 principal_kind text NOT NULL CHECK(principal_kind IN ('user','service_account')),
 principal_id text NOT NULL CHECK(length(principal_id)=36),
 organization_id text NOT NULL CHECK(length(organization_id)=36),
 role text NOT NULL CHECK(role IN ('viewer','executor','editor','admin')),
 granted_at text NOT NULL CHECK(length(granted_at)=24),
 PRIMARY KEY(principal_kind,principal_id,organization_id),
 CHECK(role<>'admin' OR principal_kind='user'));
CREATE INDEX access_organization_grants_organization ON access_organization_grants(organization_id);
INSERT INTO access_organization_grants(principal_kind,principal_id,organization_id,role,granted_at)
 SELECT 'user',u.id,o.id,'viewer',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 FROM access_users u CROSS JOIN organizations o
 WHERE u.role='none' AND o.retired=0 AND EXISTS(SELECT 1 FROM access_settings WHERE id=1 AND default_role='viewer');
ALTER TABLE access_grants DROP CONSTRAINT access_grants_role_check;
UPDATE access_grants SET role='editor' WHERE role='member';
ALTER TABLE access_grants ADD CONSTRAINT access_grants_role_check CHECK(role IN ('viewer','executor','editor'));
ALTER TABLE access_settings DROP COLUMN default_role;
DELETE FROM access_service_account_environments a WHERE NOT EXISTS(
 SELECT 1 FROM environments e JOIN environment_versions v ON v.environment_id=e.id AND v.version=e.version
 WHERE e.id=a.environment_id AND e.archived_at IS NULL
 AND (e.type='prod' OR (e.type='stage' AND v.document_json::json->>'confirm'='true')));
CREATE INDEX access_audit_at ON access_audit(at);
ALTER TABLE access_tokens ADD COLUMN session_made bigint NOT NULL DEFAULT 0 CHECK(session_made IN (0,1));
UPDATE access_tokens SET session_made=1 WHERE EXISTS(SELECT 1 FROM access_audit a
 WHERE a.action='token.create' AND a.target_id=access_tokens.id AND a.via='session');
ALTER TABLE access_users ADD COLUMN email_key text;
UPDATE access_users SET email_key=translate(email,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz') WHERE email IS NOT NULL;
CREATE INDEX access_users_email_key ON access_users(email_key);
`;
