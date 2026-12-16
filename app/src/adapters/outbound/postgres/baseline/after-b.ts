import { byteLength, jsonNumber, jsonText, jsonValid } from '../dialect.js';
import { jsonElements, jsonKey } from '../dialect-json.js';
import { row } from './common.js';
import { TERMINAL, abortIf, triggerFunction as fn } from './phases.js';

/**
 * Domain (c) objects that need P4b's domain (b) tables, exported unapplied as `domainCAfterB` by
 * `baseline/index.ts`: the FKs from (c) tables to (b) parents (attempt_output_allocations,
 * execution_records, attempts, runs, run_notes) and runs' history_summary_capture, which reads
 * (c) output tables. The evidence views are in `evidence-views.ts`. The other (b)-table triggers
 * that read (c) tables are P4b's `domainBAfterCSql` (`after-c.ts`); this file does not repeat them.
 */
const ALLOCATION = 'attempt_output_allocations(attempt_id,run_id,organization_id,workspace_id)';
const OWNER = 'attempt_id,run_id,organization_id,workspace_id';
const RECORD = 'attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,generation';
const RECORD_KEY =
  'execution_records(attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,acknowledged_generation)';

export const afterBForeignKeys: readonly { table: string; columns: string; sql: string }[] = [
  ['execution_output_payloads', 'attempt_id', 'execution_records(attempt_id)'],
  ['execution_output_sources', RECORD, RECORD_KEY],
  ['execution_output_absences', RECORD, RECORD_KEY],
  ['execution_output_absences', OWNER, ALLOCATION],
  ['execution_output_finalizations', OWNER, ALLOCATION],
  ['execution_output_absence_finalizations', OWNER, ALLOCATION],
  ['backend_cleanup_controls', OWNER, 'attempts(id,run_id,organization_id,workspace_id)'],
  ['output_deletion_intents', 'run_id,organization_id,workspace_id', 'runs(id,organization_id,workspace_id)'],
  ['output_deletion_intents', OWNER, 'attempts(id,run_id,organization_id,workspace_id)'],
  ['history_note_grams', 'run_id', 'run_notes(run_id)'],
].map(([table, columns, references]) => ({
  table: table!,
  columns: columns!,
  sql: `ALTER TABLE ${table} ADD FOREIGN KEY(${columns}) REFERENCES ${references};\n`,
}));

const summary = (path: string) => jsonText('NEW.history_summary_json', path);
const summaryEqual = (path: string, other: string, otherPath: string) =>
  `${jsonKey('NEW.history_summary_json', path)}=${jsonKey(other, otherPath)}`;
const scoped =
  'f.run_id=NEW.id AND f.attempt_id=NEW.active_attempt_id AND f.organization_id=NEW.organization_id AND f.workspace_id=NEW.workspace_id';
const artifacts = (alias: string) => jsonElements('p.canonical_json', '$.result.artifacts', alias);

/**
 * `valid_history_summary(text, id, attempt)` is a SQLite callback (`runHistorySummaryMatches`); its
 * portable half (valid JSON of at most 2,048 bytes) is checked here and the rest stays in the
 * application's `admitHistorySummary`, as P3 left it.
 */
const historySummary = fn(
  'history_summary_capture',
  [
    abortIf(
      `NOT ${jsonValid('NEW.history_summary_json')} OR ${byteLength('NEW.history_summary_json')}>2048`,
      'invalid history projection',
    ),
    abortIf(
      `NEW.state NOT IN ${TERMINAL} OR ${summary('$.retainedLogicalBytes')} IS NOT NULL
  OR ${summary('$.metadataAllowanceBytes')} IS NOT NULL OR ${summary('$.availability')}='pending'`,
      'invalid history projection',
    ),
    abortIf(
      `NOT EXISTS(SELECT 1 FROM execution_output_finalizations f WHERE ${scoped})
  AND NOT (${summary('$.availability')}='not_recorded' AND EXISTS(SELECT 1 FROM execution_output_absence_finalizations f WHERE ${scoped}))`,
      'history requires retained source facts',
    ),
    abortIf(
      `${summary('$.availability')}='ready' AND NOT EXISTS(
  SELECT 1 FROM execution_output_finalizations f JOIN execution_output_payloads p ON p.attempt_id=f.attempt_id AND p.kind='manifest'
  CROSS JOIN LATERAL ${artifacts('a')}
  WHERE f.attempt_id=NEW.active_attempt_id AND f.generation=1
  AND ${jsonNumber('NEW.history_summary_json', '$.source.generation')}=f.generation
  AND ${summary('$.source.manifestDigest')}=f.manifest_digest AND ${jsonText('a.value', '$.kind')}='numeric-final'
  AND ${summaryEqual('$.source.numericArtifactId', 'a.value', '$.artifactId')}
  AND ${summaryEqual('$.source.numericSha256', 'a.value', '$.sha256')})`,
      'history numeric source mismatch',
    ),
    abortIf(
      `${summary('$.publishedArtifactBytes')} IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM execution_output_payloads p WHERE p.attempt_id=NEW.active_attempt_id AND p.kind='manifest'
  AND ${jsonNumber('NEW.history_summary_json', '$.publishedArtifactBytes')}=
  coalesce((SELECT sum(${jsonNumber('a.value', '$.bytes')}) FROM ${artifacts('a')}),0))`,
      'history catalogue bytes mismatch',
    ),
  ].join('\n'),
);

export const afterBTriggerNames: readonly string[] = ['history_summary_capture'];

export const afterBSql =
  afterBForeignKeys.map((key) => key.sql).join('') +
  historySummary +
  row(
    'history_summary_capture',
    'BEFORE UPDATE OF history_summary_json',
    'runs',
    'history_summary_capture',
    'NEW.history_summary_json IS NOT NULL',
  );
