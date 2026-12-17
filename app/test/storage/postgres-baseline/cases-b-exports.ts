import { SHA, ids, retireWs2 } from './fixture.js';
import {
  ASSIGNMENT,
  EXPORT_DIGEST,
  assignment,
  claimExport,
  exportInsert,
  idsB,
  orderInsert,
  originalInsert,
  pinInsert,
} from './fixture-b.js';
import type { TriggerCase } from './trigger-cases.js';
import { ORDER, abort, permit } from './outcomes.js';

/** Domain (b) trigger cases for export_jobs and its custody tables. */
const { org, ws, ws2 } = ids;
const { exp1, expAtt1, exp2, expAtt2, journal2, fresh } = idsB;
const q = (text: string) => `'${text.replaceAll("'", "''")}'`;
const order2 = orderInsert(expAtt2, 'standalone_export');
const export2 = exportInsert(exp2, expAtt2);
const usageBefore = 'CREATE TEMP TABLE usage_before AS SELECT charged_bytes AS c FROM installation_storage_usage';
const usageDelta = 'SELECT u.charged_bytes-b.c FROM installation_storage_usage u, usage_before b';
const updateExport = (set: string) => `UPDATE export_jobs SET ${set} WHERE id='${exp1}'`;
const cancel = updateExport("cancellation_requested=1,cancelled_by='user',version=version+1");
const claimed = [pinInsert(exp1), claimExport(exp1)];

const result = {
  purpose: 'standalone_export', exportId: exp1, assignmentDigest: ASSIGNMENT, status: 'succeeded',
  artifact: { artifactId: 'art', bytes: 10, sha256: SHA },
};
const exportSnapshot = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    attemptId: expAtt1, organizationId: org, workspaceId: ws, generation: 1, intentDigest: EXPORT_DIGEST, state: 'exited',
    lastSeq: 0, admission: { state: 'released', disposition: 'settled' }, exportResult: result, ...extra,
  });
const sourceJson = JSON.stringify({
  manifest: {
    manifestDigest: 'a'.repeat(64),
    binding: { organizationId: org, workspaceId: ws, attemptId: expAtt1, generation: 1, journalAuthority: journal2, intentDigest: EXPORT_DIGEST },
    result,
  },
  sourceDigest: 'a'.repeat(64),
  closure: { finalAgentSeq: 0 },
});
const snapshotted = [...claimed, updateExport(`snapshot_json=${q(exportSnapshot())},version=3`)];
const sourceInsert = (json = sourceJson) =>
  `INSERT INTO export_sources(export_id,assignment_digest,manifest_digest,source_digest,source_json,final_agent_seq) VALUES('${exp1}','${ASSIGNMENT}','${'a'.repeat(64)}','${'a'.repeat(64)}',${q(json)},0)`;
const artifactInsert = (bytes = 10) =>
  `INSERT INTO export_artifacts(export_id,artifact_id,token,bytes,sha256,"offset",phase,version) VALUES('${exp1}','art','tok',${bytes},'${SHA}',0,'transferring',1)`;
const sourced = [...snapshotted, sourceInsert()];
const absenceInsert = `INSERT INTO export_absences(export_id,proof_digest,proof_json) VALUES('${exp1}','${'a'.repeat(64)}','{}')`;
const failInput = `UPDATE input_blobs SET state='failed',reason='io',version=version+1 WHERE id='${ids.input1}'`;

export const exportJobCases: TriggerCase[] = [
  { id: 'exports_insert_permit', setup: [order2, usageBefore], probe: export2, after: usageDelta, expect: permit('3145728') },
  { id: 'exports_insert_retained', probe: exportInsert(exp1, expAtt1), expect: abort('retained export identity') },
  { id: 'exports_insert_fresh', setup: [order2], probe: export2.replace("'queued',0)", "'dispatching',0)"), expect: abort('invalid fresh export') },
  { id: 'exports_insert_order', probe: export2, expect: abort('export order mismatch') },
  { id: 'exports_insert_revision', setup: [order2], probe: export2.replace('"revisionDigest":"digest"', '"revisionDigest":"other"'), expect: abort('export revision mismatch') },
  {
    id: 'exports_insert_unsafe',
    setup: [order2, 'UPDATE installation_storage_usage SET charged_bytes=9007199254740000'],
    probe: export2,
    expect: abort('unsafe export charge'),
  },
  { id: 'export_jobs_retired_workspace', setup: [order2, retireWs2], probe: export2.replaceAll(`'${ws}'`, `'${ws2}'`), expect: abort('retired workspace') },
  { id: 'exports_immutable', probe: updateExport('mode=mode,version=version+1'), expect: abort('immutable export intent') },
  { id: 'exports_cancelled_by', probe: updateExport('cancellation_requested=1,version=version+1'), expect: abort('invalid export cancellation source') },
  { id: 'exports_cancel_permit', probe: cancel, expect: permit() },
  { id: 'exports_delivery', probe: claimExport(exp1), expect: abort('invalid export delivery claim') },
  { id: 'exports_delivery_permit', setup: [pinInsert(exp1), usageBefore], probe: claimExport(exp1), after: usageDelta, expect: permit('65536') },
  { id: 'exports_progress_version', probe: updateExport('version=version+2'), expect: abort('invalid export progression') },
  { id: 'exports_progress_charge', probe: updateExport('output_charged=5,version=version+1'), expect: abort('export charge without delivery') },
  {
    id: 'exports_progress_unsafe',
    setup: [pinInsert(exp1), 'UPDATE installation_storage_usage SET charged_bytes=9007199254740981'],
    probe: claimExport(exp1),
    expect: abort('unsafe export charge'),
  },
  { id: 'exports_progress_publication', setup: claimed, probe: updateExport("state='ready',execution_charged=0,version=3"), expect: abort('export publication missing') },
  {
    id: 'exports_progress_terminal',
    setup: claimed,
    probe: updateExport("state='failed',execution_charged=0,output_charged=0,version=3"),
    expect: abort('export terminal custody missing'),
  },
  { id: 'exports_progress_release', setup: claimed, probe: updateExport('execution_charged=0,version=3'), expect: abort('export release custody missing') },
  { id: 'exports_snapshot', setup: claimed, probe: updateExport(`snapshot_json='{"attemptId":"x"}',version=3`), expect: abort('export snapshot mismatch') },
  { id: 'exports_snapshot_permit', setup: claimed, probe: updateExport(`snapshot_json=${q(exportSnapshot())},version=3`), expect: permit() },
  { id: 'exports_retained', probe: `DELETE FROM export_jobs WHERE id='${exp1}'`, expect: abort('retained export custody') },
  { id: 'retention_funding_export_jobs_insert', setup: [order2], guards: { retention: 'apply:intents' }, probe: export2, expect: abort('outside retention reservation') },
  { id: 'retention_funding_export_jobs_update', guards: { retention: 'apply:intents' }, probe: cancel, expect: abort('outside retention reservation') },
  { id: 'settlement_export_jobs_insert', setup: [order2], guards: { settlement: 'insert' }, probe: export2, expect: abort('outside settlement ownership') },
  { id: 'settlement_export_jobs_update', guards: { settlement: 'insert' }, probe: cancel, expect: abort('outside settlement ownership') },
];

export const exportCustodyCases: TriggerCase[] = [
  { id: 'export_original_insert_permit', setup: [order2, export2], probe: originalInsert(exp2, expAtt2), expect: permit() },
  { id: 'export_original_insert_retained', probe: originalInsert(exp1, expAtt1), expect: abort('export original mismatch') },
  {
    id: 'export_original_insert_inputs',
    setup: [order2, export2],
    probe: originalInsert(exp2, expAtt2, assignment(exp2, expAtt2, [])),
    expect: abort('export original mismatch'),
  },
  { id: 'export_original_immutable', probe: 'UPDATE export_originals SET profile_json=profile_json', expect: abort('immutable export original') },
  { id: 'export_original_retained', probe: 'DELETE FROM export_originals', expect: abort('retained export original') },
  { id: 'export_pin_insert_permit', probe: pinInsert(exp1), expect: permit() },
  { id: 'export_pin_insert_mismatch', probe: pinInsert(exp1, 'f'.repeat(64)), expect: abort('export input pin mismatch') },
  { id: 'export_pin_insert_duplicate', setup: [pinInsert(exp1)], probe: pinInsert(exp1), expect: abort('export input pin mismatch') },
  { id: 'export_pin_immutable', setup: [pinInsert(exp1)], probe: 'UPDATE export_input_pins SET bytes=bytes', expect: abort('immutable export pin') },
  { id: 'export_pin_retained', setup: [pinInsert(exp1)], probe: 'DELETE FROM export_input_pins', expect: abort('retained export pin') },
  { id: 'export_input_retained', setup: [pinInsert(exp1)], probe: failInput, expect: abort('export input producer retained') },
  { id: 'export_input_retained_permit', probe: failInput, expect: permit() },
  { id: 'export_source_insert_permit', setup: snapshotted, probe: sourceInsert(), expect: permit() },
  { id: 'export_source_insert_undelivered', probe: sourceInsert(), expect: abort('export source mismatch') },
  { id: 'export_source_insert_binding', setup: snapshotted, probe: sourceInsert(sourceJson.replace(journal2, fresh)), expect: abort('export source mismatch') },
  { id: 'export_source_immutable', setup: sourced, probe: 'UPDATE export_sources SET final_agent_seq=final_agent_seq', expect: abort('immutable export source') },
  { id: 'export_source_retained', setup: sourced, probe: 'DELETE FROM export_sources', expect: abort('retained export source') },
  { id: 'export_artifact_insert_permit', setup: sourced, probe: artifactInsert(), expect: permit() },
  { id: 'export_artifact_insert_mismatch', setup: sourced, probe: artifactInsert(11), expect: abort('export artifact mismatch') },
  { id: 'export_artifact_progress', setup: [...sourced, artifactInsert()], probe: 'UPDATE export_artifacts SET version=version+2', expect: abort('invalid export artifact progression') },
  { id: 'export_artifact_progress_permit', setup: [...sourced, artifactInsert()], probe: 'UPDATE export_artifacts SET "offset"=5,version=2', expect: permit() },
  {
    id: 'export_artifact_identity',
    setup: [...sourced, artifactInsert()],
    probe: "UPDATE export_artifacts SET token='other',version=2",
    expect: abort('immutable export artifact'),
  },
  { id: 'export_artifact_retained', setup: [...sourced, artifactInsert()], probe: 'DELETE FROM export_artifacts', expect: abort('retained export artifact') },
  { id: 'export_absence_insert', probe: absenceInsert, expect: abort('export absence mismatch') },
  { id: 'retention_funding_export_input_pins_insert', guards: { retention: 'apply:intents' }, probe: pinInsert(exp1), expect: abort('outside retention reservation') },
  { id: 'settlement_export_input_pins_insert', guards: { settlement: 'insert' }, probe: pinInsert(exp1), expect: abort('outside settlement ownership') },
  {
    id: 'settlement_export_originals_delete',
    guards: { settlement: 'purge:runs' },
    probe: 'DELETE FROM export_originals',
    expect: abort('outside settlement ownership'),
    postgres: { expect: abort('retained export original'), why: ORDER },
  },
];
