import type { SqlConnection } from './connection.js';
import { runSearchTerms } from '@beetle/contracts/api';
/**
 * Pure value computation: the JSON array of search grams for one folded name or note.
 * <=4094 distinct 3-scalar strings; even JSON escapes stay below 128 KiB.
 */
export function historySearchTermsJson(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid indexed name');
  return JSON.stringify(runSearchTerms(value));
}
/** Registered before migrations: the sole search fold/tokenizer also owns trigger updates. */
export function registerSearchFold(db: SqlConnection): void {
  db.function('history_search_terms', { deterministic: true }, historySearchTermsJson);
}
