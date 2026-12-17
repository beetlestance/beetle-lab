/**
 * Decision 059: the installation's one automation token, a row that the owner's first token
 * inserts. Only the token's SHA-256 digest (base64url) and its creation time are stored; deleting
 * the token clears both and keeps the row. Writes are compare-and-swap on `version`; the row is
 * never deleted. Like every installation row, no retention or settlement frame may write it.
 * Frozen: never derive this from the current token shape. Metadata migration 053, after 052
 * (decision 058).
 */
const fences = ['INSERT', 'UPDATE', 'DELETE']
  .map(
    (
      event,
    ) => `CREATE TRIGGER retention_funding_automation_token_${event.toLowerCase()} BEFORE ${event} ON automation_token
 WHEN retention_metadata_active()=1 BEGIN SELECT RAISE(ABORT,'outside retention reservation');END;
CREATE TRIGGER settlement_automation_token_${event.toLowerCase()} BEFORE ${event} ON automation_token
 WHEN backend_settlement_active()=1 BEGIN SELECT RAISE(ABORT,'outside settlement ownership');END;`,
  )
  .join('\n');
export const migration053 = `
CREATE TABLE automation_token (
 id INTEGER PRIMARY KEY CHECK(id=1),
 version INTEGER NOT NULL CHECK(typeof(version)='integer' AND version BETWEEN 1 AND 9007199254740991),
 token_sha256 TEXT CHECK(token_sha256 IS NULL OR (typeof(token_sha256)='text' AND length(token_sha256)=43)),
 created_at TEXT CHECK(created_at IS NULL OR (typeof(created_at)='text' AND length(created_at)=24)),
 CHECK((token_sha256 IS NULL)=(created_at IS NULL)));
CREATE TRIGGER automation_token_insert BEFORE INSERT ON automation_token WHEN NEW.version!=1
 BEGIN SELECT RAISE(ABORT,'automation token starts at version 1');END;
CREATE TRIGGER automation_token_update BEFORE UPDATE ON automation_token
 WHEN NEW.id IS NOT OLD.id OR NEW.version!=OLD.version+1
 BEGIN SELECT RAISE(ABORT,'monotonic automation token');END;
CREATE TRIGGER automation_token_retained BEFORE DELETE ON automation_token
 BEGIN SELECT RAISE(ABORT,'retained automation token');END;
${fences}
PRAGMA user_version=53;
`;
