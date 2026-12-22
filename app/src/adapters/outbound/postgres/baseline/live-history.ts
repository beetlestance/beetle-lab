import { globMatch } from '../dialect.js';
import { LIVE_HISTORY_MAX_BYTES } from '../../sqlite/live-history/limits.js';

const uuid = (column: string) => `length(${column})=36 AND ${globMatch(column, '*[^0-9a-f-]*', true)}`;

/**
 * Domain (c), the interim history of a run that is still going (decision 076, SQLite migration 060): one
 * header row per attempt and one row per kept window, removed with the attempt. Step 60 reuses it.
 */
export const liveHistorySql = `
CREATE TABLE execution_live_history (
 attempt_id text PRIMARY KEY CHECK(${uuid('attempt_id')}) REFERENCES attempts(id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
 producer_epoch text NOT NULL CHECK(${uuid('producer_epoch')}),
 subset_digest text NOT NULL CHECK(length(subset_digest)=64 AND ${globMatch('subset_digest', '*[^0-9a-f]*', true)}),
 scope_json text NOT NULL CHECK(length(convert_to(scope_json,'UTF8'))<=1024),
 subset_json text NOT NULL CHECK(length(convert_to(subset_json,'UTF8'))<=16384),
 prefix_json text CHECK(prefix_json IS NULL OR length(convert_to(prefix_json,'UTF8'))<=4096),
 stride_ms bigint NOT NULL CHECK(stride_ms>=0),
 updated_at text NOT NULL CHECK(length(updated_at)=24));
CREATE TABLE execution_live_windows (
 attempt_id text NOT NULL REFERENCES execution_live_history(attempt_id) ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
 sequence bigint NOT NULL CHECK(sequence BETWEEN 1 AND 65536),
 start_ms bigint NOT NULL CHECK(start_ms>=0),
 end_ms bigint NOT NULL CHECK(end_ms=start_ms+1000),
 series_json text NOT NULL CHECK(length(convert_to(series_json,'UTF8'))<=65536),
 bytes bigint NOT NULL CHECK(bytes BETWEEN 2 AND ${LIVE_HISTORY_MAX_BYTES}),
 nodes bigint NOT NULL CHECK(nodes>=1),
 PRIMARY KEY(attempt_id,sequence));
`;
