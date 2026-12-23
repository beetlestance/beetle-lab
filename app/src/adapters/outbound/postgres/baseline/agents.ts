import { agentSizeStepSql } from '../steps/step067.js';
import { agentOwnerStepSql } from '../steps/step070.js';

/**
 * Domain (a): SQLite migration 064 (decision 078), the agents and label requirements. Step 64 reuses it, so it stays
 * frozen: a later column goes into a step of its own, which the baseline adds after these tables.
 */
export const agentTablesSql = `
CREATE TABLE agents (
 id text PRIMARY KEY CHECK(length(id)=36),
 kind text NOT NULL CHECK(kind IN ('bundled','remote')),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
 labels_json text NOT NULL CHECK(length(labels_json) BETWEEN 2 AND 512),
 draining bigint NOT NULL DEFAULT 0 CHECK(draining IN (0,1)),
 token_digest text CHECK(token_digest IS NULL OR length(token_digest)=43),
 token_expires_at text CHECK(token_expires_at IS NULL OR length(token_expires_at)=24),
 public_key text CHECK(public_key IS NULL OR length(public_key) BETWEEN 40 AND 128),
 journal_authority text CHECK(journal_authority IS NULL OR length(journal_authority)=36),
 release text CHECK(release IS NULL OR length(release) BETWEEN 1 AND 64),
 created_at text NOT NULL CHECK(length(created_at)=24),
 last_seen_at text CHECK(last_seen_at IS NULL OR length(last_seen_at)=24),
 revoked_at text CHECK(revoked_at IS NULL OR length(revoked_at)=24));
CREATE UNIQUE INDEX agents_name ON agents(name) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX agents_authority ON agents(journal_authority) WHERE journal_authority IS NOT NULL;
CREATE TABLE agent_requirements (
 scope_id text PRIMARY KEY CHECK(length(scope_id)=36),
 scope_kind text NOT NULL CHECK(scope_kind IN ('workspace','suite')),
 organization_id text NOT NULL CHECK(length(organization_id)=36),
 workspace_id text NOT NULL CHECK(length(workspace_id)=36),
 label text NOT NULL CHECK(length(label) BETWEEN 1 AND 40));
INSERT INTO agents(id,kind,name,labels_json,created_at)
 VALUES('00000000-0000-4000-8000-0000000000a1','bundled','bundled','[]','2026-12-23T00:00:00.000Z');
`;
export const agentsSql = `${agentTablesSql}${agentSizeStepSql}${agentOwnerStepSql}`;
