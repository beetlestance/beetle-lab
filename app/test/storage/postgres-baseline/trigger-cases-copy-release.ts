import { idsB } from './fixture-b.js';
import { idsC } from './fixture-c.js';
import { plant, rows } from './fixture-custody.js';
import { abort, permit, rowKeyed } from './outcomes.js';
import type { TriggerCase } from './trigger-cases.js';

/**
 * Synthetic writes against output_copy_releases (decision 057, SQLite migration 051), on P4b's
 * acknowledged attempt with a planted finalization or absence receipt (`fixture-custody.ts`).
 */
const { att1, run1, run2 } = idsB;
const insert = rows.copyRelease.sql;
const NEEDS = abort('copy release needs a finalised original');
const IMMUTABLE = abort('immutable copy release');
const RETAINED = abort('retained copy release');
const SETTLEMENT = abort('settlement original immutable');
const cleaned = "UPDATE output_copy_releases SET state='cleaned'";
const remove = 'DELETE FROM output_copy_releases';
const stateAfter = 'SELECT state FROM output_copy_releases';

const insertCases: TriggerCase[] = [
  { id: 'output_copy_release_insert_unfinalised', probe: insert, expect: NEEDS },
  { id: 'output_copy_release_insert_cleaned', setup: plant('finalization'), probe: insert.replace("'pending')", "'cleaned')"), expect: NEEDS },
  { id: 'output_copy_release_insert_scope', setup: plant('finalization'), probe: insert.replace(`'${run1}'`, `'${run2}'`), expect: NEEDS },
  { id: 'output_copy_release_insert_finalized', setup: plant('finalization'), probe: insert, after: stateAfter, expect: permit('pending') },
  { id: 'output_copy_release_insert_absence', setup: plant('absence', 'receipt'), probe: insert, after: stateAfter, expect: permit('pending') },
  { id: 'output_copy_release_id_case', setup: plant('finalization'), probe: insert.replace(idsC.release1, idsC.release1.replace('0000', 'ABCD')), expect: { outcome: 'check' } },
  { id: 'output_copy_release_id_length', setup: plant('finalization'), probe: insert.replace(idsC.release1, idsC.release1.slice(1)), expect: { outcome: 'check' } },
  { id: 'output_copy_release_id_layout', setup: plant('finalization'), probe: insert.replace(idsC.release1, idsC.release1.replace('-', '_')), expect: { outcome: 'check' } },
  { id: 'output_copy_release_attempt_key', setup: plant('finalization', 'copyRelease'), probe: insert.replace(idsC.release1, idsC.request1), expect: { outcome: 'unique' } },
  { id: 'settlement_output_copy_releases_insert', setup: plant('finalization'), guards: { settlement: 'insert' }, probe: insert, expect: SETTLEMENT },
];

const updateCases: TriggerCase[] = [
  { id: 'output_copy_release_update_cleaned', setup: plant('finalization', 'copyRelease'), probe: cleaned, after: stateAfter, expect: permit('cleaned') },
  { id: 'output_copy_release_update_pending', setup: plant('finalization', 'copyRelease'), probe: "UPDATE output_copy_releases SET state='pending'", expect: IMMUTABLE },
  { id: 'output_copy_release_update_reopen', setup: [...plant('finalization', 'copyRelease'), cleaned], probe: "UPDATE output_copy_releases SET state='pending'", expect: IMMUTABLE },
  { id: 'output_copy_release_update_again', setup: [...plant('finalization', 'copyRelease'), cleaned], probe: cleaned, expect: IMMUTABLE },
  { id: 'output_copy_release_update_identity', setup: plant('finalization', 'copyRelease'), probe: `UPDATE output_copy_releases SET state='cleaned',release_id='${idsC.request1}'`, expect: IMMUTABLE },
  { id: 'output_copy_release_update_scope', setup: plant('finalization', 'copyRelease'), probe: `UPDATE output_copy_releases SET state='cleaned',workspace_id='${att1}'`, expect: IMMUTABLE },
  { id: 'settlement_output_copy_releases_update', setup: plant('finalization', 'copyRelease'), guards: { settlement: 'insert' }, probe: cleaned, expect: SETTLEMENT },
];

const deleteCases: TriggerCase[] = [
  { id: 'output_copy_release_retained', setup: plant('finalization', 'copyRelease'), probe: remove, expect: RETAINED },
  { id: 'output_copy_release_retained_other_purge', setup: plant('finalization', 'copyRelease'), guards: { settlement: 'purge:runs' }, probe: remove, expect: RETAINED },
  ...rowKeyed(
    { id: 'output_copy_release_retained_purge', setup: plant('finalization', 'copyRelease'), guards: { settlement: 'purge:output_copy_releases' }, rows: { settlement: [att1] }, probe: remove, expect: permit() },
    'retained copy release',
  ),
];

export const triggerCasesCopyRelease: readonly TriggerCase[] = [...insertCases, ...updateCases, ...deleteCases];
