import type { DatabaseSync } from 'node:sqlite';

/**
 * An agent up to 3.6.0 stopped its engines when it shut down and recorded the stop as `cancelled`, which only a
 * user's cancel may be: without one, neither closure view ever let the run finish, so it stayed `finalizing`.
 * Both views now close such a run `errored` / `artifact_incomplete`. Metadata migration 063.
 */
const wrapper = "json_extract(e.snapshot_json,'$.exitEvidence.reason')";
const status = "json_extract(p.canonical_json,'$.result.execution.status')";
const agentCancel = `${wrapper}='cancelled' OR ${status}='cancelled'`;
const proof = "json_extract(s.proof_json,'$.reason')";

type Edit = readonly [prior: RegExp, next: string];
const literal = (text: string): RegExp => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'gu');

const finalization: readonly Edit[] = [
  [
    /\s+OR json_extract\(e\.snapshot_json,'\$\.exitEvidence\.reason'\)='cancelled' OR [^\n]+\n\s+OR json_extract\(e\.snapshot_json,'\$\.cancelRequested'\)=1 THEN NULL/gu,
    ` THEN NULL\n  WHEN ${agentCancel} THEN 'errored'`,
  ],
  [
    literal("WHEN json_extract(e.snapshot_json,'$.exitEvidence.exitCode')!=0 THEN CASE WHEN"),
    `WHEN ${agentCancel} THEN 'artifact_incomplete'\n  WHEN json_extract(e.snapshot_json,'$.exitEvidence.exitCode')!=0 THEN CASE WHEN`,
  ],
];
const absence: readonly Edit[] = [
  [literal(`ELSE ${proof} END reason`), `ELSE coalesce(nullif(${proof},'cancelled'),'artifact_incomplete') END reason`],
  [/\s+AND \(r\.cancellation_requested=1 OR [\s\S]+?\) execution_ready/gu, ' execution_ready'],
];

function rewrite(db: DatabaseSync, view: string, edits: readonly Edit[]): void {
  let sql = db.prepare("SELECT sql FROM sqlite_schema WHERE type='view' AND name=?").get(view)?.sql;
  if (typeof sql !== 'string') throw new Error(`Missing view ${view}`);
  for (const [prior, next] of edits) {
    if (sql.match(prior)?.length !== 1) throw new Error(`Unexpected predecessor of ${view}`);
    sql = sql.replace(prior, () => next);
  }
  db.exec(`DROP VIEW ${view};\n${sql};`);
}

/** Caller owns the exclusive transaction. */
export function migrate063(db: DatabaseSync): void {
  rewrite(db, 'output_finalization_evidence', finalization);
  rewrite(db, 'output_absence_evidence', absence);
  db.exec('PRAGMA user_version=63;');
}
