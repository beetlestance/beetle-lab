import type { DatabaseSync } from 'node:sqlite';
import { rewriteRunsCheck } from './migration020.js';

// Frozen schema58 spelling: change only this CHECK, never derive it from a future enum.
const oldCheck = `reason TEXT CHECK(reason IS NULL OR reason IN ('invalid_config','unsupported_capability','budget_unavailable','setup_failed',
 'engine_crash','memory_limit','timeout','clock_integrity','output_limit','cancelled','execution_lost','artifact_incomplete','cursor_expired','conflicting_digest','invalid_protocol'))`;
const newCheck = oldCheck.replace("'execution_lost',", "'execution_lost','runtime_lost',");

/** A run whose engine vanished closes as runtime_lost (decision 075). Caller owns the exclusive transaction. */
export function migrate059(db: DatabaseSync): void {
  rewriteRunsCheck(db, { oldCheck, newCheck, absent: "'runtime_lost'", version: 59 });
}
