import { byteLength, jsonValid } from '../dialect.js';
import { deletedIdentity, frameFences, guardOpen, guardOutside, refuse, row } from './common.js';

/**
 * Domain (a), installation-wide rows: settings, receipts, the local browser session and the
 * installation storage charge (installation_storage_usage, seeded with its one row at 0).
 */
const tables = `
CREATE TABLE settings (
 scope_key text PRIMARY KEY, id text NOT NULL UNIQUE CHECK(id=lower(id)), kind text NOT NULL,
 organization_id text, workspace_id text, version bigint NOT NULL CHECK(version>=1),
 value_json text NOT NULL CHECK(${byteLength('value_json')}<=32768),
 CHECK((kind='installation' AND organization_id IS NULL AND workspace_id IS NULL AND scope_key='installation') OR
 (kind='organization' AND organization_id IS NOT NULL AND workspace_id IS NULL AND scope_key='organization:'||organization_id) OR
 (kind='workspace' AND organization_id IS NOT NULL AND workspace_id IS NOT NULL AND scope_key='workspace:'||organization_id||':'||workspace_id)),
 FOREIGN KEY(organization_id) REFERENCES organizations(id),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id));
CREATE INDEX settings_namespace ON settings(organization_id,workspace_id,id);
CREATE TABLE receipts (
 scope_key text NOT NULL, request_id text NOT NULL CHECK(request_id=lower(request_id)),
 digest text NOT NULL, result_json text NOT NULL CHECK(${byteLength('result_json')}<=2097152),
 PRIMARY KEY(scope_key,request_id));
CREATE TABLE local_browser_session (
 id bigint PRIMARY KEY CHECK(id=1), version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
 session_json text CHECK(session_json IS NULL OR (${byteLength('session_json')}<=1024 AND ${jsonValid('session_json')})));
CREATE TABLE installation_storage_usage (
 id bigint PRIMARY KEY CHECK(id=1),
 charged_bytes bigint NOT NULL CHECK(charged_bytes BETWEEN 0 AND 9007199254740991));
INSERT INTO installation_storage_usage(id,charged_bytes) VALUES(1,0);
`;

const functions = `
CREATE FUNCTION settings_delete_marker() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM namespace_deletions WHERE settings_id=OLD.id)
 THEN PERFORM beetle_abort('namespace deletion marker required'); END IF;
 RETURN OLD; END $$;
CREATE FUNCTION settings_retired_organization_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.organization_id IS NOT NULL AND EXISTS(SELECT 1 FROM organizations o WHERE o.id=NEW.organization_id AND o.retired=1)
 THEN PERFORM beetle_abort('retired organization'); END IF;
 RETURN NEW; END $$;
-- settings_retired_organization_update and _delete: TG_OP picks the row to return.
CREATE FUNCTION settings_retired_organization() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.organization_id IS NOT NULL AND EXISTS(SELECT 1 FROM organizations o WHERE o.id=OLD.organization_id AND o.retired=1)
 THEN PERFORM beetle_abort('retained organization settings'); END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW; END $$;
CREATE FUNCTION settings_retired_workspace() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF OLD.kind='workspace' AND EXISTS(
  SELECT 1 FROM workspaces w WHERE w.id=OLD.workspace_id AND w.organization_id=OLD.organization_id AND w.retired=1)
 THEN PERFORM beetle_abort('retained workspace settings'); END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW; END $$;
CREATE FUNCTION usage_no_replace() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM installation_storage_usage) THEN PERFORM beetle_abort('retained usage'); END IF;
 RETURN NEW; END $$;
`;

const settingsTriggers =
  row('settings_delete_marker', 'BEFORE DELETE', 'settings', 'settings_delete_marker') +
  deletedIdentity('settings') +
  row('settings_retired_organization_delete', 'BEFORE DELETE', 'settings', 'settings_retired_organization') +
  row('settings_retired_organization_insert', 'BEFORE INSERT', 'settings', 'settings_retired_organization_insert') +
  row('settings_retired_organization_update', 'BEFORE UPDATE', 'settings', 'settings_retired_organization') +
  row('settings_retired_workspace_delete', 'BEFORE DELETE', 'settings', 'settings_retired_workspace') +
  row('settings_retired_workspace_update', 'BEFORE UPDATE', 'settings', 'settings_retired_workspace') +
  frameFences('settings');

/**
 * receipts: SQLite's retention_funding_receipts_insert admits the exact prepared receipt through
 * retention_owner_write_allowed('receipt', …); here only the apply frame's receipts phase may write
 * one. retention_batch_request reads retention_snapshots and is added by P4c.
 */
const receiptTriggers =
  refuse(
    'retention_funding_receipts_insert',
    'BEFORE INSERT',
    'receipts',
    'outside retention reservation',
    guardOutside('retention', ['apply:receipts']),
  ) + frameFences('receipts', ['retention_funding_receipts_insert']);

const sessionTriggers =
  refuse(
    'local_browser_session_update',
    'BEFORE UPDATE',
    'local_browser_session',
    'monotonic local credential',
    'NEW.id IS DISTINCT FROM OLD.id OR NEW.version<>OLD.version+1',
  ) + frameFences('local_browser_session');

/**
 * installation_storage_usage: the SQLite counter callbacks compared the exact before/after tuple
 * with the prepared frame. Postgres admits the counter only in the frame's usage phase.
 */
const usageTriggers =
  refuse(
    'retention_usage_update',
    'BEFORE UPDATE',
    'installation_storage_usage',
    'different retention charge',
    guardOutside('retention', ['reserve:usage', 'expiry:usage']),
  ) +
  refuse(
    'settlement_usage_insert',
    'BEFORE INSERT',
    'installation_storage_usage',
    'retained settlement usage',
    guardOpen('settlement'),
  ) +
  refuse(
    'settlement_usage_update',
    'BEFORE UPDATE',
    'installation_storage_usage',
    'different settlement credit',
    guardOutside('settlement', ['usage']),
  ) +
  refuse('usage_no_delete', 'BEFORE DELETE', 'installation_storage_usage', 'retained usage') +
  row('usage_no_replace', 'BEFORE INSERT', 'installation_storage_usage', 'usage_no_replace');

export const installationSql =
  tables + functions + settingsTriggers + receiptTriggers + sessionTriggers + usageTriggers;
