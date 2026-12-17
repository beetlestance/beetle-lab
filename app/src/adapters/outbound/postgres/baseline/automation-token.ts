import { frameFences, refuse } from './common.js';

/**
 * Domain (a): SQLite migration 053 (decision 059), the installation's one automation token. One
 * row holding only the token's SHA-256 digest and creation time (both cleared when the owner
 * deletes the token), inserted at version 1, then compare-and-swap on `version`, never deleted; no
 * retention or settlement frame may write it.
 */
export const automationTokenSql =
  `
CREATE TABLE automation_token (
 id bigint PRIMARY KEY CHECK(id=1), version bigint NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
 token_sha256 text CHECK(token_sha256 IS NULL OR length(token_sha256)=43),
 created_at text CHECK(created_at IS NULL OR length(created_at)=24),
 CHECK((token_sha256 IS NULL)=(created_at IS NULL)));
` +
  refuse(
    'automation_token_insert',
    'BEFORE INSERT',
    'automation_token',
    'automation token starts at version 1',
    'NEW.version<>1',
  ) +
  refuse(
    'automation_token_update',
    'BEFORE UPDATE',
    'automation_token',
    'monotonic automation token',
    'NEW.id IS DISTINCT FROM OLD.id OR NEW.version<>OLD.version+1',
  ) +
  refuse('automation_token_retained', 'BEFORE DELETE', 'automation_token', 'retained automation token') +
  frameFences('automation_token');
