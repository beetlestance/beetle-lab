/** PostgreSQL migration step 73: SQLite migration 073, secrets of an environment (decision 088). */
export const environmentSecretStepSql = `
CREATE TABLE environment_secrets (
 id text PRIMARY KEY CHECK(length(id)=36 AND id=lower(id)),
 environment_id text NOT NULL, organization_id text NOT NULL,
 level text NOT NULL CHECK(level IN ('organization','workspace','person')),
 owner text NOT NULL CHECK(length(owner)<=64),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
 destination text NOT NULL CHECK(length(destination) BETWEEN 1 AND 200),
 key_id text NOT NULL CHECK(length(key_id)=16),
 nonce text NOT NULL CHECK(length(nonce)=16),
 sealed text NOT NULL CHECK(length(sealed) BETWEEN 1 AND 32768),
 single_line bigint NOT NULL CHECK(single_line IN (0,1)),
 version bigint NOT NULL CHECK(version>=1),
 updated_at text NOT NULL CHECK(length(updated_at)=24),
 updated_by text CHECK(updated_by IS NULL OR length(updated_by) BETWEEN 1 AND 128),
 UNIQUE(environment_id,level,owner,name),
 FOREIGN KEY(environment_id) REFERENCES environments(id) DEFERRABLE INITIALLY IMMEDIATE);
CREATE OR REPLACE FUNCTION environments_organization_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.retired=0 THEN
  DELETE FROM environment_secrets WHERE organization_id=OLD.id;
  DELETE FROM environment_person_values WHERE organization_id=OLD.id;
  DELETE FROM environment_versions WHERE environment_id IN (SELECT id FROM environments WHERE organization_id=OLD.id);
  DELETE FROM environments WHERE organization_id=OLD.id;
 END IF;
 RETURN OLD; END $$;
`;
