/**
 * Decision 088: secrets of an environment, held only as ciphertext made outside the database. `owner` is empty for
 * the organisation, the workspace id, or the person. Metadata migration 073.
 */
export const migration073 = `
CREATE TABLE environment_secrets (
 id TEXT PRIMARY KEY CHECK(length(id)=36 AND id=lower(id)),
 environment_id TEXT NOT NULL, organization_id TEXT NOT NULL,
 level TEXT NOT NULL CHECK(level IN ('organization','workspace','person')),
 owner TEXT NOT NULL CHECK(length(owner)<=64),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
 destination TEXT NOT NULL CHECK(length(destination) BETWEEN 1 AND 200),
 key_id TEXT NOT NULL CHECK(length(key_id)=16),
 nonce TEXT NOT NULL CHECK(length(nonce)=16),
 sealed TEXT NOT NULL CHECK(length(sealed) BETWEEN 1 AND 32768),
 single_line INTEGER NOT NULL CHECK(single_line IN (0,1)),
 version INTEGER NOT NULL CHECK(version>=1),
 updated_at TEXT NOT NULL CHECK(length(updated_at)=24),
 updated_by TEXT CHECK(updated_by IS NULL OR length(updated_by) BETWEEN 1 AND 128),
 UNIQUE(environment_id,level,owner,name),
 FOREIGN KEY(environment_id) REFERENCES environments(id));
-- The order of two triggers on one event is not defined, and secrets must go before their environments.
DROP TRIGGER environments_organization_delete;
CREATE TRIGGER environments_organization_delete BEFORE DELETE ON organizations WHEN OLD.retired=0 BEGIN
 DELETE FROM environment_secrets WHERE organization_id=OLD.id;
 DELETE FROM environment_person_values WHERE organization_id=OLD.id;
 DELETE FROM environment_versions WHERE environment_id IN (SELECT id FROM environments WHERE organization_id=OLD.id);
 DELETE FROM environments WHERE organization_id=OLD.id;
END;
PRAGMA user_version=73;
`;
