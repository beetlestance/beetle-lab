import { heldCharge } from '../../sqlite/agents/charge.js';
import { byteLength, jsonIsWholeNumber, jsonNumber } from '../dialect.js';
import { deletedIdentity, frameFences, refuse, row } from './common.js';

/**
 * Domain (a), namespaces: organizations, workspaces, folders and namespace_deletions at
 * metadata schema 50, translated from the SQLite chain (migrations 001, 029, 035, 036, 040).
 */
const tables = `
CREATE TABLE organizations (
 id text PRIMARY KEY CHECK(id=lower(id)), version bigint NOT NULL CHECK(version>=1),
 name text NOT NULL, slug text NOT NULL UNIQUE, retired bigint NOT NULL DEFAULT 0 CHECK(retired IN (0,1)),
 retired_slug text CHECK(retired_slug IS NULL OR ${byteLength('retired_slug')}<=128));
CREATE INDEX organizations_visible ON organizations(id) WHERE retired=0;
CREATE TABLE workspaces (
 id text PRIMARY KEY CHECK(id=lower(id)), organization_id text NOT NULL,
 version bigint NOT NULL CHECK(version>=1), name text NOT NULL, folded_name text NOT NULL,
 root_folder_id text NOT NULL UNIQUE, retired bigint NOT NULL DEFAULT 0 CHECK(retired IN (0,1)),
 UNIQUE(id,organization_id), UNIQUE(organization_id,folded_name),
 FOREIGN KEY(organization_id) REFERENCES organizations(id));
CREATE INDEX workspaces_page ON workspaces(organization_id,id);
CREATE INDEX workspaces_visible ON workspaces(organization_id,id) WHERE retired=0;
CREATE TABLE folders (
 id text PRIMARY KEY CHECK(id=lower(id)), organization_id text NOT NULL, workspace_id text NOT NULL,
 parent_id text, version bigint NOT NULL CHECK(version>=1), name text NOT NULL, folded_name text NOT NULL,
 UNIQUE(id,organization_id,workspace_id), UNIQUE(organization_id,workspace_id,parent_id,folded_name),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id),
 FOREIGN KEY(parent_id,organization_id,workspace_id) REFERENCES folders(id,organization_id,workspace_id));
CREATE UNIQUE INDEX folders_one_root ON folders(organization_id,workspace_id) WHERE parent_id IS NULL;
CREATE INDEX folders_children ON folders(organization_id,workspace_id,parent_id,id);
CREATE INDEX folders_page ON folders(organization_id,workspace_id,id);
ALTER TABLE workspaces ADD FOREIGN KEY(root_folder_id,organization_id,id)
 REFERENCES folders(id,organization_id,workspace_id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE namespace_deletions (
 id text PRIMARY KEY CHECK(length(id) BETWEEN 36 AND 45 AND id=lower(id)),
 kind text NOT NULL CHECK(kind IN ('organization','workspace','folder')),
 scope_key text NOT NULL CHECK(length(scope_key)<=110),
 version bigint NOT NULL CHECK(version BETWEEN 2 AND 9007199254740991),
 root_id text UNIQUE CHECK(root_id IS NULL OR (length(root_id) BETWEEN 36 AND 45 AND root_id=lower(root_id))),
 settings_id text UNIQUE CHECK(settings_id IS NULL OR (length(settings_id) BETWEEN 36 AND 45 AND settings_id=lower(settings_id))),
 charged_bytes bigint NOT NULL CHECK(charged_bytes=2048));
`;

const retirement = `
CREATE FUNCTION organization_retire_binding() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (NEW.retired=0 AND (NEW.retired_slug IS NOT NULL OR substr(NEW.slug,1,1)=chr(1))) OR (NEW.retired<>OLD.retired AND NOT (
  OLD.retired=0 AND NEW.retired=1 AND NEW.slug=chr(1)||OLD.id AND NEW.retired_slug=OLD.slug AND NEW.id=OLD.id
  AND NEW.version=OLD.version AND NEW.name=OLD.name
  AND NOT EXISTS(SELECT 1 FROM workspaces w WHERE w.organization_id=OLD.id AND w.retired=0)
  AND EXISTS(SELECT 1 FROM namespace_deletions d WHERE d.kind='organization' AND d.id=OLD.id AND d.version=OLD.version+1
  AND d.scope_key='installation')))
 THEN PERFORM beetle_abort('organization retirement requires marker'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION organizations_delete_marker() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM namespace_deletions WHERE kind='organization' AND id=OLD.id AND version=OLD.version+1)
 THEN PERFORM beetle_abort('namespace deletion marker required'); END IF;
 RETURN OLD; END $$;
CREATE FUNCTION workspace_retire_binding() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (NEW.retired=0 AND substr(NEW.folded_name,1,1)=chr(1)) OR (NEW.retired<>OLD.retired AND NOT (
  OLD.retired=0 AND NEW.retired=1 AND NEW.folded_name=chr(1)||OLD.id AND NEW.id=OLD.id AND NEW.organization_id=OLD.organization_id
  AND NEW.root_folder_id=OLD.root_folder_id AND NEW.version=OLD.version AND NEW.name=OLD.name AND EXISTS(
  SELECT 1 FROM namespace_deletions d WHERE d.kind='workspace' AND d.id=OLD.id AND d.version=OLD.version+1
  AND d.root_id=OLD.root_folder_id AND d.scope_key='organization:'||OLD.organization_id)))
 THEN PERFORM beetle_abort('workspace retirement requires marker'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION workspaces_delete_marker() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM namespace_deletions WHERE kind='workspace' AND id=OLD.id AND version=OLD.version+1)
 THEN PERFORM beetle_abort('namespace deletion marker required'); END IF;
 RETURN OLD; END $$;
CREATE FUNCTION workspaces_retired_organization() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM organizations o WHERE o.id=NEW.organization_id AND o.retired=1)
 THEN PERFORM beetle_abort('retired organization'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION folders_root_invariant() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (NEW.parent_id IS NULL) <>
  (NEW.id=(SELECT root_folder_id FROM workspaces WHERE id=NEW.workspace_id AND organization_id=NEW.organization_id))
 THEN PERFORM beetle_abort('root invariant'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION folders_delete_marker() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM namespace_deletions WHERE (kind='folder' AND id=OLD.id AND version=OLD.version+1)
  OR (kind='workspace' AND root_id=OLD.id AND id=OLD.workspace_id))
 THEN PERFORM beetle_abort('namespace deletion marker required'); END IF;
 RETURN OLD; END $$;
`;

/**
 * Unfinished work that blocks a workspace marker: the four checks of SQLite's
 * namespace_marker_binding (active runs, charged executions, unfinished or charged exports and
 * unsettled inputs), kept in one function so that trigger reads as SQLite's single body.
 */
export const workspaceBusyFunctionSql = `
CREATE OR REPLACE FUNCTION beetle_workspace_busy(org text, ws text) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN
 RETURN EXISTS(SELECT 1 FROM runs WHERE organization_id=org AND workspace_id=ws
  AND state IN ('queued','dispatching','active','finalizing') LIMIT 1)
  OR EXISTS(SELECT 1 FROM execution_records e WHERE organization_id=org AND workspace_id=ws AND ${heldCharge('e')} LIMIT 1)
  OR EXISTS(SELECT 1 FROM export_jobs WHERE organization_id=org AND workspace_id=ws
  AND (state NOT IN ('ready','failed','cancelled') OR execution_charged=1) LIMIT 1)
  OR EXISTS(SELECT 1 FROM input_blobs WHERE organization_id=org AND workspace_id=ws
  AND state IN ('staging','publishing','deleting') LIMIT 1); END $$;
`;

/** Shared with step 64, like the cleanup control's (settlement.ts). */
export const markerFundingFunctionSql = `CREATE OR REPLACE FUNCTION namespace_marker_funding() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (SELECT charged_bytes FROM installation_storage_usage WHERE id=1) IS NULL
  OR NOT EXISTS(SELECT 1 FROM settings s, installation_storage_usage u WHERE s.scope_key='installation' AND u.id=1
  AND ${jsonIsWholeNumber('s.value_json', '$.pool.storageBytes')}
  AND ${jsonNumber('s.value_json', '$.pool.storageBytes')} BETWEEN 0 AND 9007199254740991
  AND ${jsonIsWholeNumber('s.value_json', '$.pool.freeSpaceReserveBytes')}
  AND ${jsonNumber('s.value_json', '$.pool.freeSpaceReserveBytes')} BETWEEN 0 AND 9007199254740991
  AND u.charged_bytes<=9007199254740991-2048)
 THEN PERFORM beetle_abort('namespace marker capacity'); END IF;
 RETURN NEW; END $$;
`;

const markers = `
CREATE FUNCTION namespace_marker_binding() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.kind='organization' AND EXISTS(SELECT 1 FROM organizations target WHERE target.id=NEW.id
  AND EXISTS(SELECT 1 FROM workspaces WHERE retired=0 AND organization_id=target.id LIMIT 1))
 THEN PERFORM beetle_abort('namespace not empty'); END IF;
 IF NEW.kind='folder' AND EXISTS(SELECT 1 FROM folders target WHERE target.id=NEW.id AND (
  EXISTS(SELECT 1 FROM folders WHERE organization_id=target.organization_id AND workspace_id=target.workspace_id AND parent_id=target.id LIMIT 1)
  OR EXISTS(SELECT 1 FROM suites WHERE organization_id=target.organization_id AND workspace_id=target.workspace_id AND folder_id=target.id LIMIT 1)
  OR EXISTS(SELECT 1 FROM input_blobs WHERE organization_id=target.organization_id AND workspace_id=target.workspace_id AND folder_id=target.id LIMIT 1)))
 THEN PERFORM beetle_abort('namespace not empty'); END IF;
 IF NEW.kind='workspace' AND EXISTS(SELECT 1 FROM workspaces target WHERE target.id=NEW.id
  AND beetle_workspace_busy(target.organization_id, target.id))
 THEN PERFORM beetle_abort('workspace has unfinished work'); END IF;
 IF NOT (
  (NEW.kind='organization' AND NEW.scope_key='installation' AND NEW.root_id IS NULL AND EXISTS(
   SELECT 1 FROM organizations o JOIN settings s ON s.scope_key='organization:'||o.id WHERE o.id=NEW.id AND o.retired=0
   AND o.version=NEW.version-1 AND s.id=NEW.settings_id)) OR
  (NEW.kind='workspace' AND EXISTS(SELECT 1 FROM workspaces w JOIN settings s ON s.scope_key='workspace:'||w.organization_id||':'||w.id
   WHERE w.id=NEW.id AND w.retired=0 AND NEW.scope_key='organization:'||w.organization_id AND w.version=NEW.version-1
   AND NEW.root_id=w.root_folder_id AND NEW.settings_id=s.id)) OR
  (NEW.kind='folder' AND NEW.root_id IS NULL AND NEW.settings_id IS NULL AND EXISTS(SELECT 1 FROM folders f
   WHERE f.id=NEW.id AND f.parent_id IS NOT NULL AND f.version=NEW.version-1 AND NEW.scope_key='workspace:'||f.organization_id||':'||f.workspace_id)))
 THEN PERFORM beetle_abort('namespace marker binding'); END IF;
 RETURN NEW; END $$;
${markerFundingFunctionSql}CREATE FUNCTION namespace_marker_charge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE installation_storage_usage SET charged_bytes=charged_bytes+2048 WHERE id=1;
 UPDATE workspaces SET retired=1,folded_name=chr(1)||id WHERE NEW.kind='workspace' AND id=NEW.id;
 UPDATE organizations SET retired=1,retired_slug=slug,slug=chr(1)||id WHERE NEW.kind='organization' AND id=NEW.id
  AND EXISTS(SELECT 1 FROM workspaces WHERE organization_id=NEW.id);
 DELETE FROM settings WHERE NEW.kind<>'workspace' AND id=NEW.settings_id
  AND NOT EXISTS(SELECT 1 FROM organizations o WHERE o.id=NEW.id AND o.retired=1);
 DELETE FROM folders WHERE NEW.kind='folder' AND id=NEW.id;
 DELETE FROM organizations WHERE NEW.kind='organization' AND id=NEW.id AND retired=0;
 RETURN NULL; END $$;
`;

const triggers =
  refuse(
    'organization_active_insert',
    'BEFORE INSERT',
    'organizations',
    'invalid active organization',
    'NEW.retired<>0 OR NEW.retired_slug IS NOT NULL OR substr(NEW.slug,1,1)=chr(1)',
  ) +
  row(
    'organization_retire_binding',
    'BEFORE UPDATE OF retired,slug,retired_slug',
    'organizations',
    'organization_retire_binding',
  ) +
  refuse('organization_retired_delete', 'BEFORE DELETE', 'organizations', 'retained organization', 'OLD.retired=1') +
  refuse('organization_retired_update', 'BEFORE UPDATE', 'organizations', 'retained organization', 'OLD.retired=1') +
  row('organizations_delete_marker', 'BEFORE DELETE', 'organizations', 'organizations_delete_marker') +
  deletedIdentity('organizations') +
  frameFences('organizations') +
  refuse(
    'workspace_active_insert',
    'BEFORE INSERT',
    'workspaces',
    'invalid active workspace',
    'NEW.retired<>0 OR substr(NEW.folded_name,1,1)=chr(1)',
  ) +
  row('workspace_retire_binding', 'BEFORE UPDATE OF retired,folded_name', 'workspaces', 'workspace_retire_binding') +
  refuse('workspace_retired_delete', 'BEFORE DELETE', 'workspaces', 'retained workspace', 'OLD.retired=1') +
  refuse('workspace_retired_update', 'BEFORE UPDATE', 'workspaces', 'retained workspace', 'OLD.retired=1') +
  row('workspaces_delete_marker', 'BEFORE DELETE', 'workspaces', 'workspaces_delete_marker') +
  deletedIdentity('workspaces') +
  row('workspaces_retired_organization', 'BEFORE INSERT', 'workspaces', 'workspaces_retired_organization') +
  refuse(
    'workspaces_root_immutable',
    'BEFORE UPDATE OF root_folder_id',
    'workspaces',
    'root identity immutable',
    'NEW.root_folder_id IS DISTINCT FROM OLD.root_folder_id',
  ) +
  frameFences('workspaces') +
  row('folders_delete_marker', 'BEFORE DELETE', 'folders', 'folders_delete_marker') +
  deletedIdentity('folders') +
  row('folders_retired_workspace', 'BEFORE INSERT', 'folders', 'beetle_retired_workspace') +
  row('folders_root_insert', 'BEFORE INSERT', 'folders', 'folders_root_invariant') +
  row('folders_root_update', 'BEFORE UPDATE', 'folders', 'folders_root_invariant') +
  frameFences('folders') +
  row('namespace_marker_binding', 'BEFORE INSERT', 'namespace_deletions', 'namespace_marker_binding') +
  row('namespace_marker_charge', 'AFTER INSERT', 'namespace_deletions', 'namespace_marker_charge') +
  row('namespace_marker_funding', 'BEFORE INSERT', 'namespace_deletions', 'namespace_marker_funding') +
  refuse('namespace_marker_immutable', 'BEFORE UPDATE', 'namespace_deletions', 'retained namespace identity') +
  refuse('namespace_marker_retained', 'BEFORE DELETE', 'namespace_deletions', 'retained namespace identity');

export const namespacesSql = tables + retirement + workspaceBusyFunctionSql + markers + triggers;
