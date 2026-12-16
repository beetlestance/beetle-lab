import { attemptCases, intentCases, outboxCases, runCases } from './cases-b-runs.js';
import { eventCases, recordCases } from './cases-b-execution.js';
import { exportCustodyCases, exportJobCases } from './cases-b-exports.js';
import type { TriggerCase } from './trigger-cases.js';

/**
 * Synthetic writes against the domain (b) triggers, run on SQLite (dialect-equivalence.test.ts)
 * and on Postgres (trigger-parity.ts b) on top of the domain (a) and (b) base rows. Not covered, because no
 * SQLite write reaches them: the event_closures fences, export_absences immutability, runs_revision_count,
 * the execution ownership limit and the untracked attempt/outbox retention fences.
 */
export const triggerCasesB: readonly TriggerCase[] = [
  ...runCases,
  ...attemptCases,
  ...intentCases,
  ...outboxCases,
  ...recordCases,
  ...eventCases,
  ...exportJobCases,
  ...exportCustodyCases,
];
