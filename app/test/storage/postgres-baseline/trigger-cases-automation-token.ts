import type { TriggerCase } from './trigger-cases.js';

/** Domain (a), migration 053 (decision 059): the automation token row's triggers on both engines. */
const digest = 'A'.repeat(43);
const token = (version: number) =>
  `INSERT INTO automation_token(id,version,token_sha256,created_at) VALUES(1,${version},'${digest}','2026-12-17T08:00:00.000Z')`;
const abort = (message: string) => ({ outcome: 'abort', message }) as const;
const created = [token(1)];
export const automationTokenCases: TriggerCase[] = [
  { id: 'automation_token_insert', probe: token(2), expect: abort('automation token starts at version 1') },
  { id: 'automation_token_insert_permit', probe: token(1), expect: { outcome: 'permit' } },
  { id: 'automation_token_digest_check', probe: token(1).replace(digest, 'short'), expect: { outcome: 'check' } },
  { id: 'automation_token_pair_check', setup: created, probe: 'UPDATE automation_token SET version=2,created_at=NULL', expect: { outcome: 'check' } },
  { id: 'automation_token_update', setup: created, probe: 'UPDATE automation_token SET version=3', expect: abort('monotonic automation token') },
  { id: 'automation_token_update_id', setup: created, probe: 'UPDATE automation_token SET id=2,version=2', expect: abort('monotonic automation token') },
  { id: 'automation_token_cleared_permit', setup: created, probe: 'UPDATE automation_token SET version=2,token_sha256=NULL,created_at=NULL', expect: { outcome: 'permit' } },
  { id: 'automation_token_retained', setup: created, probe: 'DELETE FROM automation_token', expect: abort('retained automation token') },
  { id: 'retention_funding_automation_token_insert', guards: { retention: 'reserve:snapshot' }, probe: token(1), expect: abort('outside retention reservation') },
  { id: 'retention_funding_automation_token_update', setup: created, guards: { retention: 'reserve:snapshot' }, probe: 'UPDATE automation_token SET version=2', expect: abort('outside retention reservation') },
  { id: 'settlement_automation_token_update', setup: created, guards: { settlement: 'insert' }, probe: 'UPDATE automation_token SET version=2', expect: abort('outside settlement ownership') },
  { id: 'settlement_automation_token_insert', guards: { settlement: 'insert' }, probe: token(1), expect: abort('outside settlement ownership') },
];
