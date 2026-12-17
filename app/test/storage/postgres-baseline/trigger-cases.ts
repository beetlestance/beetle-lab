import type { GuardName } from '../../../src/adapters/outbound/sqlite/guard-state/index.js';
import type { FixtureRow } from './fixture-b.js';
import { CREATED, SHA, deleteF2, folder, ids, marker, retireOrg3, retireWs2, revision, stagedInput, suite } from './fixture.js';

/**
 * Synthetic writes against every domain (a) trigger, run on SQLite (dialect-equivalence.test.ts)
 * and on Postgres (trigger-parity.ts). A refusal is the trigger's message, or the constraint
 * class for CHECK/UNIQUE/NOT NULL/FOREIGN KEY failures, whose messages differ by engine.
 */
export type Outcome =
  | { outcome: 'permit'; after?: string }
  | { outcome: 'abort'; message: string }
  | { outcome: 'check' | 'unique' | 'not_null' | 'foreign_key' };

export interface TriggerCase {
  id: string;
  /** Rolled-back writes before the probe; `sqliteOnly` and `postgresOnly` rows run on one engine. */
  setup?: readonly FixtureRow[];
  guards?: Partial<Record<GuardName, string>>;
  /** The open frame's row key per guard (P5 `GuardState.row`): the IDs that name the row it writes. */
  rows?: Partial<Record<GuardName, readonly string[]>>;
  probe: string;
  /** A one-value query read after a permitted probe (AFTER-trigger effects). */
  after?: string;
  expect: Outcome;
  /** Where Postgres differs by design: its outcome and the reason. */
  postgres?: { expect: Outcome; why: string };
  /** Run on Postgres only, for this reason; its SQLite counterpart is another case (`rowKeyed`). */
  postgresOnly?: string;
}

const permit = (after?: string): Outcome => (after === undefined ? { outcome: 'permit' } : { outcome: 'permit', after });
const abort = (message: string): Outcome => ({ outcome: 'abort', message });
const check: Outcome = { outcome: 'check' };
const { org, org2, org3, org4, ws, ws2, ws3, root, f1, f2, suite: s1, suite2, suite3, input1, input2 } = ids;
const usage = 'SELECT charged_bytes FROM installation_storage_usage WHERE id=1';
const CALLBACK = 'the SQLite callback also compares the prepared row, which no row key names (a receipt has no workspace columns, a counter is row 1); Postgres reads only the phase';
const orgInsert = (orgId: string, extra = '', values = '') =>
  `INSERT INTO organizations(id,version,name,slug${extra}) VALUES('${orgId}',1,'O','slug-${orgId.slice(-4)}'${values})`;
const settingsInsert = (scope: string, settingsId: string, kind: string, o: string | null, w: string | null) =>
  `INSERT INTO settings(scope_key,id,kind,organization_id,workspace_id,version,value_json) VALUES('${scope}','${settingsId}','${kind}',${o ? `'${o}'` : 'NULL'},${w ? `'${w}'` : 'NULL'},1,'{}')`;
const setPool = (pool: string) => `UPDATE settings SET value_json='{"pool":${pool}}' WHERE scope_key='installation'`;
const deleteIn2 = `UPDATE input_blobs SET state='deleting',delete_request_id='${ids.fresh2}',version=version+1 WHERE id='${input2}'`;

const namespaceCases: TriggerCase[] = [
  { id: 'organization_active_insert', probe: orgInsert(ids.fresh, ',retired', ',1'), expect: abort('invalid active organization') },
  { id: 'organization_insert_permit', probe: orgInsert(ids.fresh), expect: permit() },
  { id: 'organization_retire_binding', probe: `UPDATE organizations SET retired_slug='x' WHERE id='${org}'`, expect: abort('organization retirement requires marker') },
  { id: 'organization_retired_update', setup: retireOrg3, probe: `UPDATE organizations SET name='x' WHERE id='${org3}'`, expect: abort('retained organization') },
  { id: 'organization_retired_delete', setup: retireOrg3, probe: `DELETE FROM organizations WHERE id='${org3}'`, expect: abort('retained organization') },
  { id: 'organizations_delete_marker', probe: `DELETE FROM organizations WHERE id='${org2}'`, expect: abort('namespace deletion marker required') },
  { id: 'organizations_deleted_identity', setup: [deleteF2], probe: orgInsert(f2), expect: abort('deleted namespace identity') },
  { id: 'organizations_deleted_identity_update', setup: [deleteF2, orgInsert(org4)], probe: `UPDATE organizations SET id='${f2}' WHERE id='${org4}'`, expect: abort('deleted namespace identity') },
  { id: 'workspace_active_insert', probe: `INSERT INTO workspaces(id,organization_id,version,name,folded_name,root_folder_id,retired) VALUES('${ids.fresh}','${org}',1,'W','new','${ids.fresh2}',1)`, expect: abort('invalid active workspace') },
  { id: 'workspace_retire_binding', probe: `UPDATE workspaces SET retired=1 WHERE id='${ws}'`, expect: abort('workspace retirement requires marker') },
  { id: 'workspace_retired_update', setup: [retireWs2], probe: `UPDATE workspaces SET name='x' WHERE id='${ws2}'`, expect: abort('retained workspace') },
  { id: 'workspace_retired_delete', setup: [retireWs2], probe: `DELETE FROM workspaces WHERE id='${ws2}'`, expect: abort('retained workspace') },
  { id: 'workspaces_delete_marker', probe: `DELETE FROM workspaces WHERE id='${ws}'`, expect: abort('namespace deletion marker required') },
  { id: 'workspaces_deleted_identity', setup: [deleteF2], probe: `INSERT INTO workspaces(id,organization_id,version,name,folded_name,root_folder_id) VALUES('${f2}','${org}',1,'W','new','${ids.fresh2}')`, expect: abort('deleted namespace identity') },
  { id: 'workspaces_retired_organization', setup: retireOrg3, probe: `INSERT INTO workspaces(id,organization_id,version,name,folded_name,root_folder_id) VALUES('${ids.fresh}','${org3}',1,'W','new','${ids.fresh2}')`, expect: abort('retired organization') },
  { id: 'workspaces_root_immutable', probe: `UPDATE workspaces SET root_folder_id='${f1}' WHERE id='${ws}'`, expect: abort('root identity immutable') },
  { id: 'folders_root_insert', probe: folder(ids.fresh, org, ws, null, 'second-root'), expect: abort('root invariant') },
  { id: 'folders_root_update', probe: `UPDATE folders SET parent_id=NULL WHERE id='${f1}'`, expect: abort('root invariant') },
  { id: 'folders_retired_workspace', setup: [retireWs2], probe: folder(ids.fresh, org, ws2, ids.root2, 'late'), expect: abort('retired workspace') },
  { id: 'folders_delete_marker', probe: `DELETE FROM folders WHERE id='${f2}'`, expect: abort('namespace deletion marker required') },
  { id: 'folders_deleted_identity', setup: [deleteF2], probe: folder(f2, org, ws, root, 'again'), expect: abort('deleted namespace identity') },
  { id: 'folders_deleted_identity_update', setup: [deleteF2], probe: `UPDATE folders SET id='${f2}' WHERE id='${f1}'`, expect: abort('deleted namespace identity') },
  { id: 'folder_insert_permit', probe: folder(ids.fresh, org, ws, root, 'f3'), expect: permit() },
  { id: 'namespace_marker_binding_folder_not_empty', probe: marker('folder', f1, `workspace:${org}:${ws}`, null, null), expect: abort('namespace not empty') },
  { id: 'namespace_marker_binding_organization_not_empty', probe: marker('organization', org, 'installation', null, ids.orgSettings), expect: abort('namespace not empty') },
  { id: 'namespace_marker_binding_workspace_busy', probe: marker('workspace', ws, `organization:${org}`, root, ids.wsSettings), expect: abort('workspace has unfinished work') },
  { id: 'namespace_marker_binding', probe: marker('folder', f2, 'installation', null, null), expect: abort('namespace marker binding') },
  { id: 'namespace_marker_funding', setup: [setPool('{"storageBytes":100,"freeSpaceReserveBytes":0}')], probe: deleteF2, expect: abort('namespace marker capacity') },
  { id: 'namespace_marker_funding_fraction', setup: [setPool('{"storageBytes":1000000000.5,"freeSpaceReserveBytes":0}')], probe: deleteF2, expect: abort('namespace marker capacity') },
  { id: 'namespace_marker_funding_text', setup: [setPool('{"storageBytes":"1000000000","freeSpaceReserveBytes":0}')], probe: deleteF2, expect: abort('namespace marker capacity') },
  { id: 'namespace_marker_funding_whole_real', setup: [setPool('{"storageBytes":1000000000.0,"freeSpaceReserveBytes":0}')], probe: deleteF2, after: usage, expect: permit('133144') },
  { id: 'namespace_marker_charge_folder', probe: deleteF2, after: `SELECT count(*) FROM folders WHERE id='${f2}'`, expect: permit('0') },
  { id: 'namespace_marker_charge_workspace', probe: retireWs2, after: `SELECT retired FROM workspaces WHERE id='${ws2}'`, expect: permit('1') },
  { id: 'namespace_marker_charge_organization', probe: marker('organization', org2, 'installation', null, ids.org2Settings), after: `SELECT count(*) FROM organizations WHERE id='${org2}'`, expect: permit('0') },
  { id: 'namespace_marker_charge_retires_organization', setup: retireOrg3.slice(0, 1), probe: retireOrg3[1]!, after: `SELECT retired FROM organizations WHERE id='${org3}'`, expect: permit('1') },
  { id: 'namespace_marker_immutable', setup: [deleteF2], probe: `UPDATE namespace_deletions SET scope_key='x' WHERE id='${f2}'`, expect: abort('retained namespace identity') },
  { id: 'namespace_marker_retained', setup: [deleteF2], probe: `DELETE FROM namespace_deletions WHERE id='${f2}'`, expect: abort('retained namespace identity') },
];

const installationCases: TriggerCase[] = [
  { id: 'settings_delete_marker', probe: `DELETE FROM settings WHERE scope_key='organization:${org2}'`, expect: abort('namespace deletion marker required') },
  { id: 'settings_deleted_identity', setup: [deleteF2, orgInsert(org4)], probe: settingsInsert(`organization:${org4}`, f2, 'organization', org4, null), expect: abort('deleted namespace identity') },
  { id: 'settings_deleted_identity_update', setup: [deleteF2], probe: `UPDATE settings SET id='${f2}' WHERE scope_key='installation'`, expect: abort('deleted namespace identity') },
  { id: 'settings_retired_organization_insert', setup: retireOrg3, probe: settingsInsert(`workspace:${org3}:${ids.fresh}`, ids.fresh2, 'workspace', org3, ids.fresh), expect: abort('retired organization') },
  { id: 'settings_retired_organization_update', setup: retireOrg3, probe: `UPDATE settings SET version=2 WHERE scope_key='organization:${org3}'`, expect: abort('retained organization settings') },
  { id: 'settings_retired_organization_delete', setup: retireOrg3, probe: `DELETE FROM settings WHERE scope_key='organization:${org3}'`, expect: abort('retained organization settings') },
  { id: 'settings_retired_workspace_update', setup: [retireWs2], probe: `UPDATE settings SET version=2 WHERE scope_key='workspace:${org}:${ws2}'`, expect: abort('retained workspace settings') },
  { id: 'settings_retired_workspace_delete', setup: [retireWs2], probe: `DELETE FROM settings WHERE scope_key='workspace:${org}:${ws2}'`, expect: abort('retained workspace settings') },
  { id: 'settings_update_permit', probe: `UPDATE settings SET version=2,value_json='{"a":1}' WHERE scope_key='organization:${org}'`, expect: permit() },
  { id: 'settings_scope_check', probe: settingsInsert(`organization:${ws3}`, ids.fresh, 'organization', org, null), expect: check },
  { id: 'receipts_insert_permit', probe: `INSERT INTO receipts(scope_key,request_id,digest,result_json) VALUES('installation','${ids.fresh}','d','{}')`, expect: permit() },
  { id: 'receipts_unique', probe: `INSERT INTO receipts(scope_key,request_id,digest,result_json) VALUES('installation','${ids.request1}','d','{}')`, expect: { outcome: 'unique' } },
  { id: 'retention_funding_receipts_insert', guards: { retention: 'apply:intents' }, probe: `INSERT INTO receipts(scope_key,request_id,digest,result_json) VALUES('installation','${ids.fresh}','d','{}')`, expect: abort('outside retention reservation') },
  {
    id: 'retention_funding_receipts_insert_phase',
    guards: { retention: 'apply:receipts' },
    probe: `INSERT INTO receipts(scope_key,request_id,digest,result_json) VALUES('installation','${ids.fresh}','d','{}')`,
    expect: abort('outside retention reservation'),
    postgres: { expect: permit(), why: CALLBACK },
  },
  { id: 'retention_funding_receipts_update', guards: { retention: 'apply:receipts' }, probe: `UPDATE receipts SET digest='x'`, expect: abort('outside retention reservation') },
  { id: 'settlement_receipts_insert', guards: { settlement: 'insert' }, probe: `INSERT INTO receipts(scope_key,request_id,digest,result_json) VALUES('installation','${ids.fresh}','d','{}')`, expect: abort('outside settlement ownership') },
  { id: 'settlement_receipts_delete', guards: { settlement: 'purge:runs' }, probe: 'DELETE FROM receipts', expect: abort('outside settlement ownership') },
  { id: 'local_browser_session_update', probe: 'UPDATE local_browser_session SET version=3 WHERE id=1', expect: abort('monotonic local credential') },
  { id: 'local_browser_session_update_permit', probe: `UPDATE local_browser_session SET version=2,session_json='{"a":1}' WHERE id=1`, expect: permit() },
  { id: 'local_browser_session_json_check', probe: `UPDATE local_browser_session SET version=2,session_json='{bad' WHERE id=1`, expect: check },
  { id: 'retention_funding_local_browser_session_update', guards: { retention: 'reserve:snapshot' }, probe: 'UPDATE local_browser_session SET version=2 WHERE id=1', expect: abort('outside retention reservation') },
  { id: 'usage_no_delete', probe: 'DELETE FROM installation_storage_usage', expect: abort('retained usage') },
  { id: 'usage_no_replace', probe: 'INSERT INTO installation_storage_usage(id,charged_bytes) VALUES(1,0)', expect: abort('retained usage') },
  { id: 'retention_usage_update', guards: { retention: 'reserve:snapshot' }, probe: `UPDATE installation_storage_usage SET charged_bytes=charged_bytes+1`, expect: abort('different retention charge') },
  {
    id: 'retention_usage_update_phase',
    guards: { retention: 'reserve:usage' },
    probe: 'UPDATE installation_storage_usage SET charged_bytes=charged_bytes+1',
    expect: abort('different retention charge'),
    postgres: { expect: permit(), why: CALLBACK },
  },
  { id: 'settlement_usage_update', guards: { settlement: 'insert' }, probe: 'UPDATE installation_storage_usage SET charged_bytes=charged_bytes-1', expect: abort('different settlement credit') },
  {
    id: 'settlement_usage_update_phase',
    guards: { settlement: 'usage' },
    probe: 'UPDATE installation_storage_usage SET charged_bytes=charged_bytes-1',
    expect: abort('different settlement credit'),
    postgres: { expect: permit(), why: CALLBACK },
  },
  { id: 'usage_permit', probe: 'UPDATE installation_storage_usage SET charged_bytes=5', after: usage, expect: permit('5') },
];

const suiteCases: TriggerCase[] = [
  { id: 'suites_retired_workspace', setup: [retireWs2], probe: suite(ids.fresh, ws2, ids.root2, 'late'), expect: abort('retired workspace') },
  { id: 'suites_insert_permit', probe: suite(ids.fresh, ws, root, 'new'), after: `SELECT latest_group FROM suites WHERE id='${ids.fresh}'`, expect: permit('no_revision') },
  { id: 'suites_latest_revision', setup: [revision(ids.fresh, suite2, ws, 1)], probe: `UPDATE suites SET current_revision_id='${ids.fresh}',version=2 WHERE id='${suite2}'`, after: `SELECT latest_group FROM suites WHERE id='${suite2}'`, expect: permit('no_runs') },
  { id: 'suites_latest_group_check', probe: `UPDATE suites SET latest_group='passed' WHERE id='${s1}'`, expect: check },
  { id: 'settlement_suites_update', guards: { settlement: 'purge:runs' }, probe: `UPDATE suites SET name='x' WHERE id='${s1}'`, expect: abort('outside settlement ownership') },
  { id: 'settlement_suites_latest', guards: { settlement: 'insert' }, probe: `UPDATE suites SET latest_group='no_runs' WHERE id='${s1}'`, expect: abort('outside settlement ownership') },
  {
    id: 'settlement_suites_latest_other_row',
    guards: { settlement: 'purge:runs' },
    rows: { settlement: [ids.fresh] },
    probe: `UPDATE suites SET latest_group='no_runs' WHERE id='${s1}'`,
    expect: abort('outside settlement ownership'),
  },
  { id: 'retention_funding_suites_insert', guards: { retention: 'expiry:delete' }, probe: suite(ids.fresh, ws, root, 'new'), expect: abort('outside retention reservation') },
  { id: 'revisions_metadata_insert', probe: `INSERT INTO suite_revisions(id,suite_id,organization_id,workspace_id,ordinal,digest,config_json,input_manifest_json,saved_at) VALUES('${ids.fresh}','${s1}','${org}','${ws}',2,'d','{}','[]','${CREATED}')`, expect: abort('revision metadata is recorded together') },
  { id: 'revisions_no_update', probe: `UPDATE suite_revisions SET digest='x' WHERE id='${ids.revision}'`, expect: abort('immutable revision') },
  { id: 'revisions_no_delete', probe: `DELETE FROM suite_revisions WHERE id='${ids.revision}'`, expect: abort('immutable revision') },
  { id: 'revisions_no_replace', probe: revision(ids.fresh, s1, ws, 1), expect: abort('immutable revision') },
  { id: 'suite_revisions_retired_workspace', setup: [retireWs2], probe: revision(ids.fresh, suite3, ws2, 1), expect: abort('retired workspace') },
  { id: 'revisions_run_count_insert', probe: revision(ids.fresh, s1, ws, 2), after: `SELECT run_count FROM suite_revision_run_counts WHERE revision_id='${ids.fresh}'`, expect: permit('0') },
  { id: 'revision_run_count_delete', probe: 'DELETE FROM suite_revision_run_counts', expect: abort('retained revision run count') },
  { id: 'settlement_suite_revision_run_counts_insert', guards: { settlement: 'insert' }, probe: revision(ids.fresh, s1, ws, 2), expect: abort('outside settlement ownership') },
  { id: 'settlement_suite_revision_run_counts_update', guards: { settlement: 'purge:runs' }, probe: 'UPDATE suite_revision_run_counts SET run_count=run_count+1', expect: abort('outside settlement ownership') },
  { id: 'settlement_suite_revision_run_counts_update_permit', setup: ['UPDATE suite_revision_run_counts SET run_count=1'], guards: { settlement: 'purge:runs' }, probe: 'UPDATE suite_revision_run_counts SET run_count=run_count-1', expect: permit() },
];

const inputCases: TriggerCase[] = [
  { id: 'inputs_insert', probe: stagedInput(ids.fresh, ws, ids.fresh2).replace("'staging'", "'published'"), expect: abort('invalid initial input') },
  { id: 'inputs_times_insert', probe: stagedInput(ids.fresh, ws, ids.fresh2).replace(`'${CREATED}'`, 'NULL'), expect: abort('input times') },
  { id: 'inputs_no_replace', probe: stagedInput(input1, ws, ids.fresh2), expect: abort('immutable input') },
  { id: 'input_blobs_retired_workspace', setup: [retireWs2], probe: stagedInput(ids.fresh, ws2, ids.fresh2).replace(`'${root}'`, `'${ids.root2}'`), expect: abort('retired workspace') },
  { id: 'inputs_insert_unsafe_charge', setup: ['UPDATE installation_storage_usage SET charged_bytes=9007199254740900'], probe: stagedInput(ids.fresh, ws, ids.fresh2), expect: abort('unsafe charge') },
  { id: 'inputs_charge', probe: stagedInput(ids.fresh, ws, ids.fresh2), after: usage, expect: permit('196644') },
  { id: 'inputs_sha256_check', probe: stagedInput(ids.fresh, ws, ids.fresh2).replace(SHA, 'A'.repeat(64)), expect: check },
  { id: 'inputs_identity_immutable', probe: `UPDATE input_blobs SET name='x',version=version+1 WHERE id='${input2}'`, expect: abort('immutable input') },
  { id: 'inputs_identity_version', probe: `UPDATE input_blobs SET "offset"=1 WHERE id='${input2}'`, expect: abort('input version') },
  { id: 'inputs_identity_transition', probe: `UPDATE input_blobs SET state='published',version=version+1 WHERE id='${input2}'`, expect: abort('input transition') },
  { id: 'inputs_identity_retained_pin', probe: `UPDATE input_blobs SET state='deleting',delete_request_id='${ids.fresh}',version=version+1 WHERE id='${input1}'`, expect: abort('retained pin') },
  { id: 'inputs_identity_progress', probe: `UPDATE input_blobs SET "offset"=5,version=version+1 WHERE id='${input2}'`, expect: permit() },
  {
    id: 'inputs_offset_literal_fraction',
    probe: `UPDATE input_blobs SET "offset"=0.5,version=version+1 WHERE id='${input2}'`,
    expect: check,
    postgres: { expect: permit(), why: 'a non-integer literal is rounded by the bigint assignment cast; a bound 0.5 fails with 22P02' },
  },
  { id: 'inputs_times_update', probe: `UPDATE input_blobs SET created_at='2026-12-18T00:00:00.000Z',version=version+1 WHERE id='${input1}'`, expect: abort('input times') },
  { id: 'inputs_no_delete', probe: `DELETE FROM input_blobs WHERE id='${input2}'`, expect: abort('retained input') },
  { id: 'inputs_release', setup: [deleteIn2], probe: `UPDATE input_blobs SET state='deleted',version=version+1 WHERE id='${input2}'`, after: usage, expect: permit('131084') },
  { id: 'settlement_input_blobs_update', guards: { settlement: 'usage' }, probe: `UPDATE input_blobs SET "offset"=5,version=version+1 WHERE id='${input2}'`, expect: abort('outside settlement ownership') },
  { id: 'input_shapes_insert_unpublished', probe: `INSERT INTO input_shapes(organization_id,workspace_id,input_id,sha256,bytes,row_count) VALUES('${org}','${ws}','${input2}','${SHA}',12,1)`, expect: abort('input shape') },
  { id: 'input_shapes_insert_duplicate', probe: `INSERT INTO input_shapes(organization_id,workspace_id,input_id,sha256,bytes,row_count) VALUES('${org}','${ws}','${input1}','${SHA}',12,1)`, expect: abort('input shape') },
  { id: 'input_shapes_no_update', probe: 'UPDATE input_shapes SET row_count=4', expect: abort('immutable input shape') },
  { id: 'input_shapes_no_delete', probe: 'DELETE FROM input_shapes', expect: abort('immutable input shape') },
  { id: 'input_usage_counts_insert', setup: [stagedInput(ids.fresh, ws, ids.fresh2)], probe: `INSERT INTO input_usage_counts(organization_id,workspace_id,input_id,revisions) VALUES('${org}','${ws}','${ids.fresh}',1)`, expect: abort('input usage count') },
  { id: 'input_usage_counts_update', probe: 'UPDATE input_usage_counts SET revisions=2', expect: abort('input usage count') },
  { id: 'input_usage_counts_no_delete', probe: 'DELETE FROM input_usage_counts', expect: abort('input usage count') },
  { id: 'pins_insert_unpublished', probe: `INSERT INTO revision_input_pins(revision_id,organization_id,workspace_id,input_id,sha256,bytes) VALUES('${ids.revision}','${org}','${ws}','${input2}','${SHA}',12)`, expect: abort('unpublished pin') },
  { id: 'pins_insert_duplicate', probe: `INSERT INTO revision_input_pins(revision_id,organization_id,workspace_id,input_id,sha256,bytes) VALUES('${ids.revision}','${org}','${ws}','${input1}','${SHA}',12)`, expect: abort('immutable pin') },
  { id: 'pins_no_update', probe: 'UPDATE revision_input_pins SET bytes=13', expect: abort('immutable pin') },
  { id: 'pins_no_delete', probe: 'DELETE FROM revision_input_pins', expect: abort('retained pin') },
  {
    id: 'input_usage_count',
    setup: [revision(ids.fresh, s1, ws, 2)],
    probe: `INSERT INTO revision_input_pins(revision_id,organization_id,workspace_id,input_id,sha256,bytes) VALUES('${ids.fresh}','${org}','${ws}','${input1}','${SHA}',12)`,
    after: `SELECT revisions FROM input_usage_counts WHERE input_id='${input1}'`,
    expect: permit('2'),
  },
  { id: 'retention_funding_folders_update', guards: { retention: 'expiry:delete' }, probe: `UPDATE folders SET name='x' WHERE id='${f1}'`, expect: abort('outside retention reservation') },
  {
    id: 'two_refusals_order',
    guards: { retention: 'expiry:delete' },
    probe: 'DELETE FROM revision_input_pins',
    expect: abort('outside retention reservation'),
    postgres: { expect: abort('retained pin'), why: 'two triggers refuse: SQLite fires the newest first, Postgres fires in name order; both are conflict' },
  },
];

export const triggerCases: readonly TriggerCase[] = [...namespaceCases, ...installationCases, ...suiteCases, ...inputCases];

/** What `engine` should report for a case. */
export function expected(item: TriggerCase, engine: 'sqlite' | 'postgres'): Outcome {
  return engine === 'postgres' && item.postgres ? item.postgres.expect : item.expect;
}
