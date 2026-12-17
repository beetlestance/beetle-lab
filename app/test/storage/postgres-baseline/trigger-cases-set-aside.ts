import { ids } from './fixture.js';
import { idsB } from './fixture-b.js';
import { abort, permit } from './outcomes.js';
import type { TriggerCase } from './trigger-cases.js';

/** Domain (c), migration 054 (decision 064): the set-aside attempt row's triggers on both engines. */
const { att1, run1 } = idsB;
const insert = `INSERT INTO attempt_set_asides(attempt_id,run_id,organization_id,workspace_id,reason,lane,set_aside_at)
 VALUES('${att1}','${run1}','${ids.org}','${ids.ws}','charge_mismatch','copy_release','2026-12-18T04:00:00.000Z')`;
const created = [insert];
const reasonAfter = 'SELECT reason FROM attempt_set_asides';
export const triggerCasesSetAside: readonly TriggerCase[] = [
  { id: 'attempt_set_aside_insert_permit', probe: insert, after: reasonAfter, expect: permit('charge_mismatch') },
  { id: 'attempt_set_aside_reason_check', probe: insert.replace("'charge_mismatch'", "'other'"), expect: { outcome: 'check' } },
  { id: 'attempt_set_aside_lane_check', probe: insert.replace("'copy_release'", "'files'"), expect: { outcome: 'check' } },
  { id: 'attempt_set_aside_id_check', probe: insert.replace(`'${att1}'`, `'${att1.replace('0', 'A')}'`), expect: { outcome: 'check' } },
  { id: 'attempt_set_aside_time_check', probe: insert.replace('.000Z', 'Z'), expect: { outcome: 'check' } },
  { id: 'attempt_set_aside_attempt_key', setup: created, probe: insert, expect: { outcome: 'unique' } },
  { id: 'attempt_set_aside_update', setup: created, probe: "UPDATE attempt_set_asides SET lane='retirement'", expect: abort('immutable set-aside attempt') },
  { id: 'attempt_set_aside_retained', setup: created, probe: 'DELETE FROM attempt_set_asides', expect: abort('retained set-aside attempt') },
  { id: 'retention_funding_attempt_set_asides_insert', guards: { retention: 'reserve:snapshot' }, probe: insert, expect: abort('outside retention reservation') },
  { id: 'settlement_attempt_set_asides_insert', guards: { settlement: 'insert' }, probe: insert, expect: abort('outside settlement ownership') },
];
