import type { DatabaseSync } from 'node:sqlite';
import { LIVE_HISTORY_BYTES } from '@beetle/contracts/api';
import type { DiskRetention } from '../../admission/index.js';
import { captureDiskRetention } from '../../admission/index.js';
import { STOPPED_HISTORY_ROW_ALLOWANCE } from '../stopped-history-value.js';
import { Failure } from '../sql.js';

/** The most stopped delivery history a closed source can still gain (Journal 029). */
const LATE_HISTORY_BYTES = LIVE_HISTORY_BYTES + STOPPED_HISTORY_ROW_ALLOWANCE;

/**
 * Retained output that admission must still fit. A hold keeps its immutable original budget P,
 * but a source with a delivery closure is sealed: its files are exactly the verified bytes and
 * only stopped delivery history can be added. Charging P until settlement let two undeleted runs
 * fill the default pool, and every later run waited with `budget_unavailable` forever. Holds
 * without a closure (including absence) still count P, and the stored counters stay exact.
 */
const RETAINED_OUTPUT = `SELECT COALESCE(SUM(CASE WHEN c.attempt_id IS NULL THEN d.output_bytes
  ELSE MIN(d.output_bytes, json_extract(s.source_json,'$.manifest.verifiedBytes')
    + COALESCE(h.charged_bytes, ${LATE_HISTORY_BYTES})) END),0) AS bytes
  FROM disk_holds d LEFT JOIN output_delivery_closures c ON c.attempt_id=d.attempt_id
  LEFT JOIN output_sources s ON s.attempt_id=c.attempt_id
  LEFT JOIN stopped_delivery_observations h ON h.attempt_id=c.attempt_id
  WHERE d.phase='retained'`;

export function diskRetention(db: DatabaseSync): DiskRetention {
  try {
    const row = db
      .prepare(
        `SELECT held_count AS heldCount, (${RETAINED_OUTPUT}) AS outputBytes,
      retained_staging_bytes AS stagingBytes,r.charged_bytes AS replayBytes,c.charged_bytes AS cleanupBytes FROM disk_retention_stats h
      JOIN agent_replay_storage r ON r.id=h.id JOIN rejected_cleanup_storage c ON c.id=h.id WHERE h.id=1`,
      )
      .get();
    return captureDiskRetention(row);
  } catch {
    throw new Failure('unavailable');
  }
}
