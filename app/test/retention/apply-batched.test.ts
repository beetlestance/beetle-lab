import { expect, it } from 'vitest';
import { transaction } from '../../src/adapters/outbound/sqlite/schema.js';
import { pruneRetentionSnapshots } from '../../src/adapters/outbound/sqlite/retention-accounting/index.js';
import { corruptRow } from '../storage/corrupt-row-fixture.js';
import { pin } from '../storage/run-pin-fixtures.js';
import { mixedApply } from './apply-mixed-fixture.js';
import { scope, uuid } from './selection-fixture.js';

/**
 * Page admission is prepared, written and verified set-based. These outcomes were recorded
 * from the one-child-at-a-time executor (same fixtures, byte-identical rows and errors) and
 * must not change. Two source Runs carry 128 published files each.
 */
type F = ReturnType<typeof mixedApply>;
const MIX = { unsent: 3, source: 2, absence: 1, files: 128 };
const tables = [
  'output_deletion_intents',
  'output_deletion_files',
  'receipts',
  'retention_progress',
  'retention_snapshots',
  'retention_workspace_epochs',
  'sqlite_sequence',
  'installation_storage_usage',
  'retention_storage',
  'backend_cleanup_controls',
  'run_pins',
];
const rows = (f: F) => tables.map((table) => f.db.prepare(`SELECT * FROM ${table}`).all());
const of = (f: F, kind: string, index: number) => f.runs.filter((run) => run.kind === kind)[index]!.runId;
const candidate = (f: F, runId: string) => f.page.candidates.find((item) => item.id === runId)!;
const attempt = (f: F, runId: string) =>
  String(f.db.prepare('SELECT active_attempt_id a FROM runs WHERE id=?').get(runId)?.a);
const workspaceKey = `workspace:${scope.organizationId}:${scope.workspaceId}`;
const at = '2026-11-14T12:00:00.000Z';

it('admits a mixed page exactly as Begin would, one receipt per candidate equal to its deletion', () => {
  const f = mixedApply(MIX);
  const epoch = f.page.epoch;
  expect(f.page.candidates).toHaveLength(6);
  const receipt = f.apply.apply(f.input);
  expect(receipt).toMatchObject({ state: 'admitted', maximumCandidates: 6 });
  const count = (sql: string) => f.db.prepare(sql).get()?.n;
  expect(count('SELECT count(*) n FROM output_deletion_intents')).toBe(6);
  expect(count('SELECT count(*) n FROM output_deletion_files')).toBe(256);
  expect(count('SELECT count(*) n FROM retention_progress')).toBe(6);
  expect(f.db.prepare('SELECT epoch FROM retention_workspace_epochs').get()?.epoch).toBe(epoch + 6);
  const sequences = f.db.prepare('SELECT id,sequence FROM output_deletion_intents ORDER BY sequence').all();
  expect(sequences.map((row) => row.id)).toEqual(f.page.candidates.map((item) => item.deletionId));
  for (const item of f.page.candidates) {
    const key = { id: item.deletionId, scope, runId: item.id };
    const stored = f.db.prepare('SELECT result_json FROM receipts WHERE scope_key=? AND request_id=?');
    const summary = f.store.execute({ kind: 'getOutputDeletion', key });
    expect(JSON.parse(String(stored.get(workspaceKey, item.requestId)?.result_json))).toEqual(summary);
  }
  expect(f.apply.apply({ ...f.input, id: uuid(50002), appliedAt: '2026-11-15T12:00:00.000Z' })).toEqual(receipt);
});

const refusals: [string, (f: F) => void, string][] = [
  ['an epoch-changing pin', (f) => pin(f, 'pinRun', of(f, 'source', 1), uuid(99999)), 'Storage conflict'],
  [
    'a pin made without an epoch change',
    (f) =>
      corruptRow(
        f.db,
        'run_pins',
        `INSERT INTO run_pins VALUES(?,?,?,'${at}',?)`,
        of(f, 'source', 1),
        scope.organizationId,
        scope.workspaceId,
        uuid(99998),
      ),
    'Storage run_pinned',
  ],
  [
    'a stale Run version',
    (f) => corruptRow(f.db, 'runs', 'UPDATE runs SET version=version+1 WHERE id=?', of(f, 'source', 1)),
    'Storage conflict',
  ],
  [
    'a damaged published slot',
    (f) =>
      corruptRow(
        f.db,
        'execution_output_slots',
        "UPDATE execution_output_slots SET slot_json='{}' WHERE attempt_id=? AND ordinal=3",
        attempt(f, of(f, 'source', 1)),
      ),
    'Storage unavailable',
  ],
  [
    'a damaged absence proof',
    (f) =>
      corruptRow(
        f.db,
        'execution_output_absences',
        "UPDATE execution_output_absences SET proof_json='{}' WHERE attempt_id=?",
        attempt(f, of(f, 'absence', 0)),
      ),
    'Storage unavailable',
  ],
  [
    'a receipt already under a candidate request',
    (f) => {
      const sql = "INSERT INTO receipts VALUES(?,?,?,'{}')";
      f.db.prepare(sql).run(workspaceKey, f.page.candidates[4]!.requestId, 'e'.repeat(64));
    },
    'Storage conflict',
  ],
  [
    'a missing cleanup control',
    (f) =>
      corruptRow(
        f.db,
        'backend_cleanup_controls',
        'DELETE FROM backend_cleanup_controls WHERE run_id=?',
        f.page.candidates[2]!.id,
      ),
    'Storage capacity_unavailable',
  ],
  [
    'a later intent refused',
    (f) =>
      f.db
        .exec(`CREATE TRIGGER z_late BEFORE INSERT ON output_deletion_intents WHEN NEW.id='${f.page.candidates[4]!.deletionId}'
        BEGIN SELECT RAISE(ABORT,'synthetic intent failure');END`),
    'synthetic intent failure',
  ],
  [
    'a later file refused',
    (f) =>
      f.db.exec(`CREATE TRIGGER z_late BEFORE INSERT ON output_deletion_files
        WHEN NEW.deletion_id='${candidate(f, of(f, 'source', 1)).deletionId}' AND NEW.ordinal=100
        BEGIN SELECT RAISE(ABORT,'synthetic file failure');END`),
    'synthetic file failure',
  ],
  [
    'the last receipt refused',
    (f) =>
      f.db
        .exec(`CREATE TRIGGER z_late BEFORE INSERT ON receipts WHEN NEW.request_id='${f.page.candidates.at(-1)!.requestId}'
        BEGIN SELECT RAISE(ABORT,'synthetic receipt failure');END`),
    'synthetic receipt failure',
  ],
  [
    'a later candidate losing its cleanup control during the writes',
    (f) =>
      f.db
        .exec(`CREATE TRIGGER z_change AFTER INSERT ON output_deletion_intents WHEN NEW.id='${f.page.candidates[0]!.deletionId}'
        BEGIN DELETE FROM backend_cleanup_controls WHERE run_id='${f.page.candidates.at(-1)!.id}';END`),
    'outside retention reservation',
  ],
  [
    'a later candidate pinned during the writes',
    (f) =>
      f.db
        .exec(`CREATE TRIGGER z_pin AFTER INSERT ON output_deletion_intents WHEN NEW.id='${f.page.candidates[0]!.deletionId}'
        BEGIN INSERT INTO run_pins VALUES('${f.page.candidates.at(-1)!.id}','${scope.organizationId}','${scope.workspaceId}','${at}','${uuid(99997)}');END`),
    'run pin outside public mutation',
  ],
  [
    'a reset intent sequence',
    (f) =>
      f.db.exec(
        "CREATE TRIGGER z_seq AFTER INSERT ON receipts BEGIN UPDATE sqlite_sequence SET seq=0 WHERE name='output_deletion_intents';END",
      ),
    'Storage conflict',
  ],
  [
    'an extra epoch advance',
    (f) =>
      f.db.exec(
        'CREATE TRIGGER z_epoch AFTER INSERT ON output_deletion_intents BEGIN UPDATE retention_workspace_epochs SET epoch=epoch+1;END',
      ),
    'invalid retention epoch change',
  ],
];
it.each(refusals)('refuses a page with %s and writes nothing', (_, change, message) => {
  const f = mixedApply(MIX);
  // Apply commits maintenance time first; take the baseline after that commit.
  transaction(f.db, () => pruneRetentionSnapshots(f.db, Date.parse(f.input.appliedAt)));
  change(f);
  const before = rows(f);
  expect(() => f.apply.apply(f.input)).toThrow(message);
  expect(rows(f)).toEqual(before);
});
