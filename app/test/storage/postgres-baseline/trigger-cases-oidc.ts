import type { TriggerCase } from './trigger-cases.js';

/** Domain (a), migration 052 (decision 058): the OIDC owner row's triggers on both engines. */
const owner = (version: number) =>
  `INSERT INTO oidc_owner(id,version,issuer,subject,owner_email,email,name,claimed_at) VALUES(1,${version},'https://i.example.test','sub','o@example.test',NULL,NULL,'2026-12-17T08:00:00.000Z')`;
const abort = (message: string) => ({ outcome: 'abort', message }) as const;
const claimed = [owner(1)];
export const oidcOwnerCases: TriggerCase[] = [
  { id: 'oidc_owner_insert', probe: owner(2), expect: abort('oidc owner starts at version 1') },
  { id: 'oidc_owner_insert_permit', probe: owner(1), expect: { outcome: 'permit' } },
  { id: 'oidc_owner_subject_check', probe: owner(1).replace("'sub'", `'${'s'.repeat(256)}'`), expect: { outcome: 'check' } },
  { id: 'oidc_owner_update', setup: claimed, probe: 'UPDATE oidc_owner SET version=3', expect: abort('monotonic oidc owner') },
  { id: 'oidc_owner_update_id', setup: claimed, probe: 'UPDATE oidc_owner SET id=2,version=2', expect: abort('monotonic oidc owner') },
  { id: 'oidc_owner_update_permit', setup: claimed, probe: "UPDATE oidc_owner SET version=2,name='N'", expect: { outcome: 'permit' } },
  { id: 'oidc_owner_retained', setup: claimed, probe: 'DELETE FROM oidc_owner', expect: abort('retained oidc owner') },
  { id: 'retention_funding_oidc_owner_insert', guards: { retention: 'reserve:snapshot' }, probe: owner(1), expect: abort('outside retention reservation') },
  { id: 'retention_funding_oidc_owner_update', setup: claimed, guards: { retention: 'reserve:snapshot' }, probe: 'UPDATE oidc_owner SET version=2', expect: abort('outside retention reservation') },
  { id: 'settlement_oidc_owner_update', setup: claimed, guards: { settlement: 'insert' }, probe: 'UPDATE oidc_owner SET version=2', expect: abort('outside settlement ownership') },
  { id: 'settlement_oidc_owner_insert', guards: { settlement: 'insert' }, probe: owner(1), expect: abort('outside settlement ownership') },
];
