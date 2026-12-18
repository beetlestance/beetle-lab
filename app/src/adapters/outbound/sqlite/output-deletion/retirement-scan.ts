import { agentRetirementReady } from './readiness.js';
import type { SqlConnection } from '../connection.js';
import type { OutputDeletionPage, OutputDeletionScan } from '../../../../ports/output-deletion-metadata.js';
import { StorageError } from '../protocol.js';
import { intentKey, summary } from './rows.js';
import { storedInteger, storedUuid } from '../stored-values.js';
import { natural } from './values.js';
import type { RetirementPosition } from './retirement-cursor.js';
import { retirementCursor, retirementPosition } from './retirement-cursor.js';
const eligible = "pending_files=0 AND kind IN ('source','absence')";
/** Capture physical candidates before ACK filtering: no unbounded anti-join walk. A set-aside attempt (064) is skipped. */
export function scanRetirements(db: SqlConnection, query: OutputDeletionScan): OutputDeletionPage {
  natural(query.limit, 32, 1);
  const position = window(db, query);
  const rows = db
    .prepare(
      `SELECT d.id,d.run_id,d.organization_id,d.workspace_id,d.sequence,${agentRetirementReady} agent_ready,
  EXISTS(SELECT 1 FROM backend_output_cleanup_acks a WHERE a.deletion_id=d.id) acked,
  EXISTS(SELECT 1 FROM attempt_set_asides s WHERE s.attempt_id=d.attempt_id) set_aside
  FROM output_deletion_intents d INDEXED BY output_deletion_retirable WHERE ${eligible} AND sequence>? AND sequence<=? ORDER BY sequence LIMIT ?`,
    )
    .all(position.after, position.upper, query.limit + 1);
  const selected = rows.slice(0, query.limit);
  const last = selected.at(-1);
  return {
    items: selected
      .filter((item) => item.acked === 0 && item.agent_ready === 1 && item.set_aside === 0)
      .map((item) => summary(db, intentKey(item))),
    nextCursor:
      rows.length > query.limit && last
        ? retirementCursor(
            { installationId: position.installationId, upper: position.upper, after: storedInteger(last.sequence, 1) },
            query.limit,
          )
        : null,
  };
}

function window(db: SqlConnection, query: OutputDeletionScan): RetirementPosition {
  const installationId = storedUuid(db.prepare("SELECT id FROM settings WHERE scope_key='installation'").get()?.id);
  const previous = retirementPosition(query);
  if (previous && previous.installationId !== installationId) throw new StorageError('invalid_input');
  if (previous) return previous;
  const upper = Number(
    db
      .prepare(
        `SELECT coalesce(max(sequence),0) upper FROM output_deletion_intents INDEXED BY output_deletion_retirable WHERE ${eligible}`,
      )
      .get()?.upper,
  );
  if (!Number.isSafeInteger(upper) || upper < 0) throw new StorageError('unavailable');
  return { installationId, upper, after: 0 };
}
