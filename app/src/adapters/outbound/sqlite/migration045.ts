import { headerUpdate } from './migration039.js';

const property = '$.admissionWait';
const waits =
  "('capacity_unknown','clock_rollback','concurrency','isolated','earlier_attempt','retention_capacity'," +
  "'budget_unavailable','output_unavailable','staging_unavailable','disk_unavailable','host_busy')";

/**
 * Advisory agent wait: the persisted header may carry the agent's latest admission deferral,
 * a known text value, only while the attempt is still offered. It grants and charges nothing.
 * Frozen copy of the migration 039 header trigger plus this one property.
 */
export const headerWithWait = headerUpdate
  .replace("'cancelRequested','systemStopReason'", "'cancelRequested','admissionWait','systemStopReason'")
  .replace(
    ' SELECT CASE WHEN NEW.result_observed<',
    ` SELECT CASE WHEN json_type(NEW.snapshot_json,'${property}') IS NOT NULL AND (
  json_type(NEW.snapshot_json,'${property}') IS NOT 'text' OR
  json_extract(NEW.snapshot_json,'${property}') NOT IN ${waits} OR
  json_extract(NEW.snapshot_json,'$.state') IS NOT 'offered')
 THEN RAISE(ABORT,'invalid advisory admission wait') END;
 SELECT CASE WHEN NEW.result_observed<`,
  );

export const migration045 = `
DROP TRIGGER output_header_update;
${headerWithWait}
PRAGMA user_version=45;
`;
