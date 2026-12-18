import { agentRetirementReady } from './readiness.js';
import type { SqlConnection } from '../connection.js';
import type { OutputDeletionPage, OutputDeletionScan } from '../../../../ports/output-deletion-metadata.js';
import { StorageError } from '../protocol.js';
import { intentKey, summary } from './rows.js';
import { storedInteger, storedUuid } from '../stored-values.js';
import { natural } from './values.js';
import { settlementCursor, settlementPosition } from './settlement-cursor.js';
/** Primary sequence horizon bounds physical work before readiness/ACK filtering; set-aside attempts (064) wait. */
export function scanSettlements(db: SqlConnection, query: OutputDeletionScan): OutputDeletionPage {
  natural(query.limit, 32, 1);
  const position = window(db, query);
  const rows = db
    .prepare(
      `SELECT d.id,d.run_id,d.organization_id,d.workspace_id,d.sequence,
  d.pending_files=0 AND (d.kind='unsent' OR (EXISTS(SELECT 1 FROM backend_output_cleanup_acks a WHERE a.deletion_id=d.id)
   AND ${agentRetirementReady}))
  AND NOT EXISTS(SELECT 1 FROM attempt_set_asides s WHERE s.attempt_id=d.attempt_id) ready
  FROM output_deletion_intents d WHERE sequence>? AND sequence<=? ORDER BY sequence LIMIT ?`,
    )
    .all(position.after, position.upper, query.limit + 1);
  const selected = rows.slice(0, query.limit);
  const last = selected.at(-1);
  return {
    items: selected.filter((row) => row.ready === 1).map((row) => summary(db, intentKey(row))),
    nextCursor:
      rows.length > query.limit && last
        ? settlementCursor({ ...position, after: storedInteger(last.sequence, 1) }, query.limit)
        : null,
  };
}

function window(db: SqlConnection, query: OutputDeletionScan) {
  const installationId = storedUuid(db.prepare("SELECT id FROM settings WHERE scope_key='installation'").get()?.id);
  const previous = settlementPosition(query);
  if (previous && previous.installationId !== installationId) throw new StorageError('invalid_input');
  const upper = previous
    ? previous.upper
    : Number(db.prepare('SELECT coalesce(max(sequence),0) upper FROM output_deletion_intents').get()?.upper);
  if (!Number.isSafeInteger(upper) || upper < 0) throw new StorageError('unavailable');
  return previous ?? { installationId, upper, after: 0 };
}
