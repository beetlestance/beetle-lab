/**
 * Decision 078: the agents one backend drives. The bundled agent is a fixed row; a remote agent
 * is pending until it redeems its join token (digest only), then bound for good to its public
 * key and journal authority. A label requirement belongs to a workspace or a suite. The two
 * guards that count held executions are recreated to leave a revoked agent's out, and the two
 * that demand an output receipt for a terminal run let revocation end it without one. The two
 * capacity guards stop comparing raw usage, which still holds a revoked agent's unused reservations:
 * the code that reserves checks `claimableUsage` in the same transaction. The advisory agent wait may also
 * be `engine_image_missing`. Metadata migration 064.
 */
import { heldCharge, revocationClosing } from './agents/charge.js';
import { absenceTerminalTriggerSql } from './output-absence/guards.js';
import { sourceTerminalTriggerSql } from './output-finalization/guards.js';
import { executionLimitTriggerSql } from './execution-guards.js';
import { cleanupControlInsertSql } from './migration021.js';
import { headerWithCpuWait } from './migration055.js';
import { markerFundingSql } from './migration026.js';
import { markerBindingSql } from './migration030.js';
import { workspaceBusySql } from './workspace-retirement/visibility.js';

export const BUNDLED_AGENT_ID = '00000000-0000-4000-8000-0000000000a1';
export const migration064 = `
CREATE TABLE agents (
 id TEXT PRIMARY KEY CHECK(length(id)=36),
 kind TEXT NOT NULL CHECK(kind IN ('bundled','remote')),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
 labels_json TEXT NOT NULL CHECK(length(labels_json) BETWEEN 2 AND 512),
 draining INTEGER NOT NULL DEFAULT 0 CHECK(draining IN (0,1)),
 token_digest TEXT CHECK(token_digest IS NULL OR length(token_digest)=43),
 token_expires_at TEXT CHECK(token_expires_at IS NULL OR length(token_expires_at)=24),
 public_key TEXT CHECK(public_key IS NULL OR length(public_key) BETWEEN 40 AND 128),
 journal_authority TEXT CHECK(journal_authority IS NULL OR length(journal_authority)=36),
 release TEXT CHECK(release IS NULL OR length(release) BETWEEN 1 AND 64),
 created_at TEXT NOT NULL CHECK(length(created_at)=24),
 last_seen_at TEXT CHECK(last_seen_at IS NULL OR length(last_seen_at)=24),
 revoked_at TEXT CHECK(revoked_at IS NULL OR length(revoked_at)=24));
CREATE UNIQUE INDEX agents_name ON agents(name) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX agents_authority ON agents(journal_authority) WHERE journal_authority IS NOT NULL;
CREATE TABLE agent_requirements (
 scope_id TEXT PRIMARY KEY CHECK(length(scope_id)=36),
 scope_kind TEXT NOT NULL CHECK(scope_kind IN ('workspace','suite')),
 organization_id TEXT NOT NULL CHECK(length(organization_id)=36),
 workspace_id TEXT NOT NULL CHECK(length(workspace_id)=36),
 label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 40));
INSERT INTO agents(id,kind,name,labels_json,created_at)
 VALUES('${BUNDLED_AGENT_ID}','bundled','bundled','[]','2026-12-23T00:00:00.000Z');
DROP TRIGGER execution_record_insert;
${executionLimitTriggerSql(
  `(SELECT count(*) FROM execution_records e INDEXED BY execution_charged WHERE ${heldCharge('e')})>=64`,
)}
DROP TRIGGER source_terminal_run;
${sourceTerminalTriggerSql(` AND ${revocationClosing}`)}
DROP TRIGGER absence_terminal_run;
${absenceTerminalTriggerSql(` AND ${revocationClosing}`)}
DROP TRIGGER namespace_marker_binding;
${markerBindingSql(workspaceBusySql)}
DROP TRIGGER cleanup_control_insert;
${cleanupControlInsertSql()}
DROP TRIGGER namespace_marker_funding;
${markerFundingSql()}
DROP TRIGGER output_header_update;
${headerWithCpuWait.replace("'cpu_unavailable')", "'cpu_unavailable','engine_image_missing')")}
PRAGMA user_version=64;
`;
