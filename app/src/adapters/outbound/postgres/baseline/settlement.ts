import { byteLength, globMatch, jsonNumber, jsonText, jsonValid } from '../dialect.js';
import { frameFences, refuse, row } from './common.js';
import { purgedOriginal } from './originals.js';
import { guardNotIn, guardNotInRow } from './phases.js';

/**
 * Domain (c), backend settlement: the cleanup control and cleanup ACK of each settled original,
 * the permanent retired-Run tombstones and the replay counter (seeded at 0 like migration 024).
 * The settlement callbacks become phase checks of the `settlement` flag (insert, purge:<table>,
 * usage, replay) and the ACK callback of the `cleanup_ack` flag. The FK from
 * backend_cleanup_controls to attempts is in `crossDomainSql` (`after-b.ts`).
 */
const digest = (column: string) => `length(${column})=64 AND ${globMatch(column, '*[^0-9a-f]*', true)}`;
const key = (column: string) => `${byteLength(column)}=36 AND ${column}=lower(${column})`;

const tables = `
CREATE TABLE backend_cleanup_controls (
 attempt_id text NOT NULL CHECK(${key('attempt_id')}), run_id text NOT NULL CHECK(${key('run_id')}),
 organization_id text NOT NULL CHECK(${key('organization_id')}), workspace_id text NOT NULL CHECK(${key('workspace_id')}),
 policy_version bigint NOT NULL CHECK(policy_version=1), reserved_bytes bigint NOT NULL CHECK(reserved_bytes=65536),
 allocation_bytes bigint NOT NULL CHECK(allocation_bytes BETWEEN 0 AND 9007199254740991),
 reserve_bytes bigint NOT NULL CHECK(reserve_bytes BETWEEN 0 AND 9007199254740991),
 PRIMARY KEY(attempt_id), UNIQUE(run_id), CHECK(reserve_bytes<=allocation_bytes));
CREATE TABLE backend_output_cleanup_acks (
 deletion_id text PRIMARY KEY CHECK(${key('deletion_id')}), version bigint NOT NULL CHECK(version=1),
 body_json text NOT NULL CHECK(${byteLength('body_json')}<=4096 AND ${jsonValid('body_json')}),
 reply_digest text NOT NULL CHECK(${digest('reply_digest')}),
 logical_bytes bigint NOT NULL CHECK(logical_bytes=${byteLength('body_json')}+512 AND logical_bytes<=4608),
 FOREIGN KEY(deletion_id) REFERENCES output_deletion_intents(id));
CREATE TABLE backend_replay_storage (
 id bigint PRIMARY KEY CHECK(id=1), original_count bigint NOT NULL CHECK(original_count BETWEEN 0 AND 9007199254740991),
 charged_bytes bigint NOT NULL CHECK(charged_bytes BETWEEN 0 AND 9007199254740991), CHECK(charged_bytes=original_count*2560));
INSERT INTO backend_replay_storage(id,original_count,charged_bytes) VALUES(1,0,0);
CREATE TABLE backend_retired_runs (
 run_id text PRIMARY KEY CHECK(length(run_id)=36 AND run_id=lower(run_id)),
 attempt_id text NOT NULL UNIQUE CHECK(length(attempt_id)=36 AND attempt_id=lower(attempt_id)),
 deletion_id text NOT NULL UNIQUE CHECK(length(deletion_id)=36 AND deletion_id=lower(deletion_id)),
 organization_id text NOT NULL, workspace_id text NOT NULL,
 tombstone_json text NOT NULL CHECK(${byteLength('tombstone_json')}<=2048 AND ${jsonValid('tombstone_json')}),
 tombstone_digest text NOT NULL CHECK(${digest('tombstone_digest')}), charged_bytes bigint NOT NULL CHECK(charged_bytes=2560),
 FOREIGN KEY(workspace_id,organization_id) REFERENCES workspaces(id,organization_id));
CREATE INDEX backend_retired_scope ON backend_retired_runs(organization_id,workspace_id,run_id);
`;

/** Shared with step 64: the reserving code checks usage, less what revoked agents never filled (decision 078). */
export const cleanupControlFunctionSql = `CREATE OR REPLACE FUNCTION cleanup_control_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM backend_cleanup_controls WHERE attempt_id=NEW.attempt_id OR run_id=NEW.run_id)
  OR NOT EXISTS(SELECT 1 FROM attempts a JOIN runs r ON r.id=a.run_id WHERE a.id=NEW.attempt_id AND r.active_attempt_id=a.id AND a.foundation_owned=1)
  OR EXISTS(SELECT 1 FROM output_deletion_intents d WHERE d.attempt_id=NEW.attempt_id
  AND NOT (${byteLength('d.request_id')}=36 AND ${byteLength('d.requested_at')}=24 AND d.run_version BETWEEN 1 AND 9007199254740991))
 THEN PERFORM beetle_abort('retained cleanup original'); END IF;
 IF NOT EXISTS(SELECT 1 FROM settings s CROSS JOIN installation_storage_usage u WHERE s.scope_key='installation' AND u.id=1
  AND NEW.allocation_bytes<=${jsonNumber('s.value_json', '$.pool.storageBytes')}
  AND NEW.reserve_bytes>=${jsonNumber('s.value_json', '$.pool.freeSpaceReserveBytes')})
 THEN PERFORM beetle_abort('cleanup control capacity'); END IF;
 RETURN NEW; END $$;
`;

const functions = `
CREATE FUNCTION cleanup_control_charge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE installation_storage_usage SET charged_bytes=charged_bytes+NEW.reserved_bytes WHERE id=1;
 RETURN NULL; END $$;
${cleanupControlFunctionSql}CREATE FUNCTION cleanup_ack_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM backend_output_cleanup_acks WHERE deletion_id=NEW.deletion_id) OR ${guardNotInRow('cleanup_ack', ['insert'], ['NEW.deletion_id'])}
 THEN PERFORM beetle_abort('cleanup ACK requires validated transaction'); END IF;
 IF NOT EXISTS(SELECT 1 FROM output_deletion_intents d JOIN backend_cleanup_controls c ON c.attempt_id=d.attempt_id
  WHERE d.id=NEW.deletion_id AND d.kind IN ('source','absence') AND d.pending_files=0
  AND c.run_id=d.run_id AND c.organization_id=d.organization_id AND c.workspace_id=d.workspace_id AND c.policy_version=1
  AND (SELECT count(*) FROM output_deletion_files WHERE deletion_id=d.id)=d.file_count
  AND NOT EXISTS(SELECT 1 FROM output_deletion_files WHERE deletion_id=d.id AND (absent<>1 OR version<>3)))
 THEN PERFORM beetle_abort('cleanup ACK requires committed file custody'); END IF;
 RETURN NEW; END $$;
CREATE FUNCTION backend_retired_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM backend_retired_runs WHERE run_id=NEW.run_id OR attempt_id=NEW.attempt_id OR deletion_id=NEW.deletion_id)
  OR ${guardNotInRow('settlement', ['insert'], ['NEW.run_id', 'NEW.attempt_id', 'NEW.deletion_id'])}
  OR NEW.organization_id IS DISTINCT FROM ${jsonText('NEW.tombstone_json', '$.organizationId')}
  OR NEW.workspace_id IS DISTINCT FROM ${jsonText('NEW.tombstone_json', '$.workspaceId')}
 THEN PERFORM beetle_abort('settlement requires validated transaction'); END IF;
 RETURN NEW; END $$;
`;

/** The replay counter and the tombstones carry retention fences only: settlement writes them. */
const settlementOnly = (table: string) => ['insert', 'update', 'delete'].map((event) => `settlement_${table}_${event}`);

const triggers =
  row('cleanup_control_charge', 'AFTER INSERT', 'backend_cleanup_controls', 'cleanup_control_charge') +
  refuse('cleanup_control_immutable', 'BEFORE UPDATE', 'backend_cleanup_controls', 'immutable cleanup control') +
  row('cleanup_control_insert', 'BEFORE INSERT', 'backend_cleanup_controls', 'cleanup_control_insert') +
  purgedOriginal('backend_cleanup_controls', 'cleanup_control_retained') +
  refuse('cleanup_ack_immutable', 'BEFORE UPDATE', 'backend_output_cleanup_acks', 'immutable cleanup ACK') +
  row('cleanup_ack_insert', 'BEFORE INSERT', 'backend_output_cleanup_acks', 'cleanup_ack_insert') +
  purgedOriginal('backend_output_cleanup_acks', 'cleanup_ack_retained') +
  refuse('backend_replay_delete', 'BEFORE DELETE', 'backend_replay_storage', 'retained replay counter') +
  refuse('backend_replay_insert', 'BEFORE INSERT', 'backend_replay_storage', 'retained replay counter') +
  refuse(
    'backend_replay_update',
    'BEFORE UPDATE',
    'backend_replay_storage',
    'replay counter requires settlement',
    guardNotIn('settlement', ['replay']),
  ) +
  frameFences('backend_replay_storage', settlementOnly('backend_replay_storage')) +
  refuse('backend_retired_delete', 'BEFORE DELETE', 'backend_retired_runs', 'permanent retired original') +
  row('backend_retired_insert', 'BEFORE INSERT', 'backend_retired_runs', 'backend_retired_insert') +
  refuse('backend_retired_update', 'BEFORE UPDATE', 'backend_retired_runs', 'immutable retired original') +
  frameFences('backend_retired_runs', settlementOnly('backend_retired_runs'));

export const settlementSql = tables + functions + triggers;
