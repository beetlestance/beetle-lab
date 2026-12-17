/**
 * Decision 058: the OIDC owner of a network installation, one row that the first verified sign-in
 * with the configured owner email inserts. Later writes are compare-and-swap on `version`; the
 * row is never deleted. `owner_email` is the configured address the claim was made for, `email`
 * and `name` the provider's last display values. Like every installation row, no retention or
 * settlement frame may write it. Frozen: never derive this from the current owner shape.
 * Metadata migration 052, after 051 (decision 057).
 */
const fences = ['INSERT', 'UPDATE', 'DELETE']
  .map(
    (event) => `CREATE TRIGGER retention_funding_oidc_owner_${event.toLowerCase()} BEFORE ${event} ON oidc_owner
 WHEN retention_metadata_active()=1 BEGIN SELECT RAISE(ABORT,'outside retention reservation');END;
CREATE TRIGGER settlement_oidc_owner_${event.toLowerCase()} BEFORE ${event} ON oidc_owner
 WHEN backend_settlement_active()=1 BEGIN SELECT RAISE(ABORT,'outside settlement ownership');END;`,
  )
  .join('\n');
const bounded = (column: string, max: number) => `typeof(${column})='text' AND length(${column}) BETWEEN 1 AND ${max}`;
export const migration052 = `
CREATE TABLE oidc_owner (
 id INTEGER PRIMARY KEY CHECK(id=1),
 version INTEGER NOT NULL CHECK(typeof(version)='integer' AND version BETWEEN 1 AND 9007199254740991),
 issuer TEXT NOT NULL CHECK(${bounded('issuer', 1024)}),
 subject TEXT NOT NULL CHECK(${bounded('subject', 255)}),
 owner_email TEXT NOT NULL CHECK(${bounded('owner_email', 254)}),
 email TEXT CHECK(email IS NULL OR (${bounded('email', 254)})),
 name TEXT CHECK(name IS NULL OR (${bounded('name', 256)})),
 claimed_at TEXT NOT NULL CHECK(typeof(claimed_at)='text' AND length(claimed_at)=24));
CREATE TRIGGER oidc_owner_insert BEFORE INSERT ON oidc_owner WHEN NEW.version!=1
 BEGIN SELECT RAISE(ABORT,'oidc owner starts at version 1');END;
CREATE TRIGGER oidc_owner_update BEFORE UPDATE ON oidc_owner
 WHEN NEW.id IS NOT OLD.id OR NEW.version!=OLD.version+1
 BEGIN SELECT RAISE(ABORT,'monotonic oidc owner');END;
CREATE TRIGGER oidc_owner_retained BEFORE DELETE ON oidc_owner
 BEGIN SELECT RAISE(ABORT,'retained oidc owner');END;
${fences}
PRAGMA user_version=52;
`;
