/**
 * Decision 036: the k6 target of each attempt, kept beside its offer so dispatch can keep two
 * runs against one service apart without reading offer payloads. Backfilled once from offers;
 * an attempt whose offer names no text target has no row and never conflicts. The row
 * leaves with its attempt when retention settles it.
 */
export const migration046 = `
CREATE TABLE attempt_targets (
 attempt_id TEXT PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
 target TEXT NOT NULL CHECK(typeof(target)='text' AND length(target) BETWEEN 1 AND 4096)
) WITHOUT ROWID;
INSERT INTO attempt_targets(attempt_id,target)
 SELECT id,json_extract(offer_json,'$.config.target') FROM attempts
 WHERE json_type(offer_json,'$.config.target')='text'
  AND length(json_extract(offer_json,'$.config.target')) BETWEEN 1 AND 4096;
PRAGMA user_version=46;
`;
