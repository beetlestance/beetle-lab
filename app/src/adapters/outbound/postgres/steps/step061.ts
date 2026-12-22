import { accessTablesSql } from '../baseline/access.js';

const uuid = 'gen_random_uuid()::text';
/**
 * Schema 60 to 61 (decision 077): the baseline's access tables, then what SQLite migration 061 carries
 * over: the settings row with the owner claim, the owner of 052 as the owner user, a local owner for an
 * installation that kept an automation token without one, and that token as the owner's token.
 */
export const accessStepSql = `${accessTablesSql}
INSERT INTO access_settings(id,default_role,owner_claim_issuer,owner_claim_email)
 SELECT 1,'none',(SELECT issuer FROM oidc_owner WHERE id=1),(SELECT owner_email FROM oidc_owner WHERE id=1);
INSERT INTO access_users(id,issuer,subject,email,name,role,disabled,created_at)
 SELECT ${uuid},issuer,subject,email,name,'owner',0,claimed_at FROM oidc_owner WHERE id=1;
INSERT INTO access_users(id,issuer,subject,email,name,role,disabled,created_at)
 SELECT ${uuid},'beetle:local','owner',NULL,NULL,'owner',0,created_at FROM automation_token
 WHERE id=1 AND token_sha256 IS NOT NULL AND NOT EXISTS(SELECT 1 FROM oidc_owner);
INSERT INTO access_tokens(id,user_id,name,prefix,token_sha256,created_at)
 SELECT ${uuid},(SELECT id FROM access_users WHERE role='owner'),'Installation token (migrated)','legacy',token_sha256,created_at
 FROM automation_token WHERE id=1 AND token_sha256 IS NOT NULL;
`;
