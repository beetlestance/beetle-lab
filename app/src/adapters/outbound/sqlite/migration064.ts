/**
 * Decision 078: the agents one backend drives. The bundled agent is a fixed row; a remote agent
 * is pending until it redeems its join token (digest only), then bound for good to its public
 * key and journal authority. A label requirement belongs to a workspace or a suite. Metadata
 * migration 064.
 */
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
PRAGMA user_version=64;
`;
