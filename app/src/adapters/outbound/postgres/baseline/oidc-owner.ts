import { frameFences, refuse } from './common.js';

/**
 * Domain (a): SQLite migration 052 (decision 058), the OIDC owner of a network installation. One
 * row, inserted at version 1 by the first verified owner sign-in, then compare-and-swap on
 * `version`, never deleted; no retention or settlement frame may write it.
 */
const bounded = (column: string, max: number) => `length(${column}) BETWEEN 1 AND ${max}`;
export const oidcOwnerSql =
  `
CREATE TABLE oidc_owner (
 id bigint PRIMARY KEY CHECK(id=1), version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
 issuer text NOT NULL CHECK(${bounded('issuer', 1024)}), subject text NOT NULL CHECK(${bounded('subject', 255)}),
 owner_email text NOT NULL CHECK(${bounded('owner_email', 254)}),
 email text CHECK(email IS NULL OR ${bounded('email', 254)}), name text CHECK(name IS NULL OR ${bounded('name', 256)}),
 claimed_at text NOT NULL CHECK(length(claimed_at)=24));
` +
  refuse('oidc_owner_insert', 'BEFORE INSERT', 'oidc_owner', 'oidc owner starts at version 1', 'NEW.version<>1') +
  refuse(
    'oidc_owner_update',
    'BEFORE UPDATE',
    'oidc_owner',
    'monotonic oidc owner',
    'NEW.id IS DISTINCT FROM OLD.id OR NEW.version<>OLD.version+1',
  ) +
  refuse('oidc_owner_retained', 'BEFORE DELETE', 'oidc_owner', 'retained oidc owner') +
  frameFences('oidc_owner');
