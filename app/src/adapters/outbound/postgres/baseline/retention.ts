import { byteLength, globMatch, jsonNumber, jsonText, jsonValid } from '../dialect.js';
import { validJsonOrNull } from '../dialect-json.js';
import { guardOpen, guardOutside, refuse, row } from './common.js';
import { guardInRow, guardNotIn, guardNotInRow, guardOutsideRow } from './phases.js';

/**
 * Domain (c), retention: the counter row (seeded at 0 like migration 025), workspace epochs,
 * snapshots and apply progress, plus receipts' retention_batch_request, which reads snapshots.
 * Every retention callback becomes a phase check of the `retention` flag (`<kind>:<phase>`, see
 * `sqlite/retention-accounting-guard/types.ts`); the executors check the prepared row first.
 */
const body = validJsonOrNull('body_json');

const tables = `
CREATE TABLE retention_storage (
 id bigint PRIMARY KEY CHECK(id=1), epoch_count bigint NOT NULL CHECK(epoch_count BETWEEN 0 AND 17592186044415),
 snapshot_count bigint NOT NULL CHECK(snapshot_count BETWEEN 0 AND 8),
 charged_bytes bigint NOT NULL CHECK(charged_bytes BETWEEN 0 AND 9007199254740991),
 clock_ms bigint NOT NULL CHECK(clock_ms BETWEEN 0 AND 253402300799999),
 CHECK(charged_bytes=epoch_count*512+snapshot_count*131072));
INSERT INTO retention_storage(id,epoch_count,snapshot_count,charged_bytes,clock_ms) VALUES(1,0,0,0,0);
CREATE TABLE retention_workspace_epochs (
 workspace_id text PRIMARY KEY, organization_id text NOT NULL,
 epoch bigint NOT NULL CHECK(epoch BETWEEN 1 AND 9007199254740991), charged_bytes bigint NOT NULL CHECK(charged_bytes=512),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id));
CREATE TABLE retention_snapshots (
 id text PRIMARY KEY CHECK(length(id)=36 AND id=lower(id)), organization_id text NOT NULL, workspace_id text NOT NULL,
 request_id text NOT NULL CHECK(length(request_id)=36 AND request_id=lower(request_id)),
 intent_digest text NOT NULL CHECK(length(intent_digest)=64 AND ${globMatch('intent_digest', '*[^0-9a-f]*', true)}),
 captured_at text NOT NULL CHECK(length(captured_at)=24), expires_at text NOT NULL CHECK(length(expires_at)=24),
 epoch bigint NOT NULL CHECK(epoch BETWEEN 1 AND 9007199254740991),
 body_json text NOT NULL CHECK(${byteLength('body_json')}<=32768 AND ${jsonValid('body_json')}),
 state text NOT NULL CHECK(state IN ('preview','applied','completed')),
 apply_json text CHECK(apply_json IS NULL OR (${jsonValid('apply_json')} AND ${byteLength('apply_json')}<=2048)),
 completed_at text CHECK(completed_at IS NULL OR length(completed_at)=24),
 charged_bytes bigint NOT NULL CHECK(charged_bytes=131072), UNIQUE(workspace_id,request_id),
 CHECK((state='preview' AND apply_json IS NULL AND completed_at IS NULL) OR (state='applied' AND apply_json IS NOT NULL AND completed_at IS NULL)
 OR (state='completed' AND apply_json IS NOT NULL AND completed_at IS NOT NULL)),
 CHECK(id=${jsonText(body, '$.id')} AND request_id=${jsonText(body, '$.requestId')} AND intent_digest=${jsonText(body, '$.intentDigest')}),
 CHECK(organization_id=${jsonText(body, '$.scope.organizationId')} AND workspace_id=${jsonText(body, '$.scope.workspaceId')}),
 CHECK(epoch=${jsonNumber(body, '$.epoch')} AND captured_at=${jsonText(body, '$.capturedAt')} AND expires_at=${jsonText(body, '$.expiresAt')}),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id));
CREATE UNIQUE INDEX retention_apply_request ON retention_snapshots(workspace_id,${jsonText('apply_json', '$.requestId')}) WHERE apply_json IS NOT NULL;
CREATE INDEX retention_expiry ON retention_snapshots(expires_at,id);
CREATE TABLE retention_progress (
 snapshot_id text NOT NULL REFERENCES retention_snapshots(id), ordinal bigint NOT NULL CHECK(ordinal BETWEEN 0 AND 99),
 run_id text NOT NULL CHECK(length(run_id)=36), deletion_id text NOT NULL CHECK(length(deletion_id)=36),
 request_id text NOT NULL CHECK(length(request_id)=36),
 body_json text NOT NULL CHECK(${jsonValid('body_json')} AND ${byteLength('body_json')}<=256),
 issue_json text CHECK(issue_json IS NULL OR (${jsonValid('issue_json')} AND ${byteLength('issue_json')}<=256)),
 CHECK(${byteLength('body_json')}+coalesce(${byteLength('issue_json')},0)<=256),
 PRIMARY KEY(snapshot_id,ordinal), UNIQUE(snapshot_id,run_id), UNIQUE(snapshot_id,deletion_id));
`;

/** The retention frame's row key (reserve, apply and completion frames): the workspace it writes in. */
const NEW_SCOPE = ['NEW.organization_id', 'NEW.workspace_id'];
const OLD_SCOPE = ['OLD.organization_id', 'OLD.workspace_id'];

const functions = `
CREATE FUNCTION retention_epoch_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF ${guardOpen('settlement')} OR EXISTS(SELECT 1 FROM retention_workspace_epochs WHERE workspace_id=NEW.workspace_id)
  OR ${guardNotInRow('retention', ['reserve:epoch'], NEW_SCOPE)}
 THEN PERFORM beetle_abort('epoch requires paid reservation'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION retention_snapshot_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF ${guardOpen('settlement')} OR NEW.state<>'preview'
  OR EXISTS(SELECT 1 FROM retention_snapshots WHERE id=NEW.id OR (workspace_id=NEW.workspace_id AND request_id=NEW.request_id))
  OR ${guardNotInRow('retention', ['reserve:snapshot'], NEW_SCOPE)}
 THEN PERFORM beetle_abort('snapshot requires paid reservation'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION retention_batch_request() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM retention_snapshots s WHERE NEW.scope_key='workspace:'||s.organization_id||':'||s.workspace_id
  AND ${jsonText('s.apply_json', '$.requestId')}=NEW.request_id)
 THEN PERFORM beetle_abort('retention request already applied'); END IF;
 RETURN NEW; END $$;
`;

const snapshotIdentity = [
  'id',
  'organization_id',
  'workspace_id',
  'request_id',
  'intent_digest',
  'captured_at',
  'expires_at',
  'epoch',
  'body_json',
  'charged_bytes',
]
  .map((column) => `NEW.${column} IS DISTINCT FROM OLD.${column}`)
  .join(' OR ');

const snapshotMoves =
  "(OLD.state='preview' AND NEW.state='applied' AND OLD.apply_json IS NULL AND NEW.apply_json IS NOT NULL AND NEW.completed_at IS NULL" +
  ` AND ${guardInRow('retention', ['apply:applied'], OLD_SCOPE)})` +
  " OR (OLD.state='applied' AND NEW.state='completed' AND NEW.apply_json IS NOT DISTINCT FROM OLD.apply_json" +
  ` AND OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL AND ${guardInRow('retention', ['completion:complete'], OLD_SCOPE)})`;

const epochChange =
  `${guardOutsideRow('retention', ['apply:intents'], OLD_SCOPE)} OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id` +
  ' OR NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.charged_bytes IS DISTINCT FROM OLD.charged_bytes' +
  ` OR NEW.epoch IS DISTINCT FROM OLD.epoch+1 OR ${guardOutside('settlement', ['purge:runs'])}`;

/**
 * storage, epochs, snapshots and progress. retention_epoch_update ran two callbacks: the apply
 * frame's epoch step (`apply:intents`) and the settlement Run purge's (`purge:runs`).
 */
const triggers =
  refuse('retention_storage_delete', 'BEFORE DELETE', 'retention_storage', 'retained retention counter') +
  refuse('retention_storage_insert', 'BEFORE INSERT', 'retention_storage', 'retained retention counter') +
  refuse(
    'retention_storage_update',
    'BEFORE UPDATE',
    'retention_storage',
    'invalid retention accounting',
    `${guardOpen('settlement')} OR ${guardNotIn('retention', ['reserve:storage', 'expiry:storage', 'clock:storage'])}`,
  ) +
  refuse('retention_epoch_delete', 'BEFORE DELETE', 'retention_workspace_epochs', 'permanent retention epoch') +
  row('retention_epoch_insert', 'BEFORE INSERT', 'retention_workspace_epochs', 'retention_epoch_insert') +
  refuse(
    'retention_epoch_update',
    'BEFORE UPDATE',
    'retention_workspace_epochs',
    'invalid retention epoch change',
    epochChange,
  ) +
  refuse(
    'retention_snapshot_delete',
    'BEFORE DELETE',
    'retention_snapshots',
    'retained retention snapshot',
    `${guardOpen('settlement')} OR ${guardNotIn('retention', ['expiry:delete'])}`,
  ) +
  row('retention_snapshot_insert', 'BEFORE INSERT', 'retention_snapshots', 'retention_snapshot_insert') +
  refuse(
    'retention_snapshot_update',
    'BEFORE UPDATE',
    'retention_snapshots',
    'immutable retention snapshot',
    `${guardOpen('settlement')} OR ${snapshotIdentity} OR NOT (${snapshotMoves})`,
  ) +
  refuse(
    'retention_progress_delete',
    'BEFORE DELETE',
    'retention_progress',
    'retained retention progress',
    `${guardOpen('settlement')} OR ${guardNotIn('retention', ['expiry:progress_delete'])}`,
  ) +
  refuse(
    'retention_progress_insert',
    'BEFORE INSERT',
    'retention_progress',
    'retention progress requires actual apply',
    `${guardOpen('settlement')} OR NEW.issue_json IS NOT NULL OR ${guardNotIn('retention', ['apply:progress'])}`,
  ) +
  refuse('retention_progress_update', 'BEFORE UPDATE', 'retention_progress', 'retained retention progress') +
  row('retention_batch_request', 'BEFORE INSERT', 'receipts', 'retention_batch_request');

export const retentionSql = tables + functions + triggers;
