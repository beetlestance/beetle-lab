import { LIVE_HISTORY_MAX_BYTES } from './live-history/limits.js';

const uuid = (column: string) =>
  `typeof(${column})='text' AND length(${column})=36 AND ${column} NOT GLOB '*[^0-9a-f-]*'`;
const hex = (column: string) => `length(${column})=64 AND ${column} NOT GLOB '*[^0-9a-f]*'`;

/**
 * Decision 076: the interim history of a run that is still going, kept from the live frames the engine
 * pushes. One header row per attempt and one row per kept window, both removed with the attempt (and the
 * windows with their header). The application bounds the rows per attempt; the checks bound each one.
 * Metadata migration 060.
 */
export const migration060 = `
CREATE TABLE execution_live_history (
 attempt_id TEXT PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE CHECK(${uuid('attempt_id')}),
 producer_epoch TEXT NOT NULL CHECK(${uuid('producer_epoch')}),
 subset_digest TEXT NOT NULL CHECK(${hex('subset_digest')}),
 scope_json TEXT NOT NULL CHECK(json_valid(scope_json) AND length(CAST(scope_json AS BLOB))<=1024),
 subset_json TEXT NOT NULL CHECK(json_valid(subset_json) AND length(CAST(subset_json AS BLOB))<=16384),
 prefix_json TEXT CHECK(prefix_json IS NULL OR (json_valid(prefix_json) AND length(CAST(prefix_json AS BLOB))<=4096)),
 stride_ms INTEGER NOT NULL CHECK(typeof(stride_ms)='integer' AND stride_ms>=0),
 updated_at TEXT NOT NULL CHECK(typeof(updated_at)='text' AND length(updated_at)=24));
CREATE TABLE execution_live_windows (
 attempt_id TEXT NOT NULL REFERENCES execution_live_history(attempt_id) ON DELETE CASCADE,
 sequence INTEGER NOT NULL CHECK(typeof(sequence)='integer' AND sequence BETWEEN 1 AND 65536),
 start_ms INTEGER NOT NULL CHECK(typeof(start_ms)='integer' AND start_ms>=0),
 end_ms INTEGER NOT NULL CHECK(typeof(end_ms)='integer' AND end_ms=start_ms+1000),
 series_json TEXT NOT NULL CHECK(json_valid(series_json) AND length(CAST(series_json AS BLOB))<=65536),
 bytes INTEGER NOT NULL CHECK(typeof(bytes)='integer' AND bytes BETWEEN 2 AND ${LIVE_HISTORY_MAX_BYTES}),
 nodes INTEGER NOT NULL CHECK(typeof(nodes)='integer' AND nodes>=1),
 PRIMARY KEY(attempt_id,sequence));
PRAGMA user_version=60;
`;
